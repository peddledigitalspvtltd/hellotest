const test=require('node:test');
const assert=require('node:assert/strict');
const expressionProgram=source=>'// @hellotest-parameter-bindings expressions-v1\n'+source;
const {buildWithUpstreamPlaywright,preActionSelectorError}=require("../../backend/lib/upstream/automationUpstreamEngineer");
const {inspectExecutablePlan}=require('../../backend/services/automationReadiness.service');
const startUrl='https://app.test/';
const goto=`await page.goto(${JSON.stringify(startUrl)});`;
const verify='await expect(page.getByRole("status")).toHaveText("Saved");';
const fill=(label,value)=>`await page.getByLabel(${JSON.stringify(label)}).fill(${JSON.stringify(value)});`;
const native=code=>({content:[{type:'text',text:'### Ran Playwright code\n```js\n'+code+'\n```\n- textbox "First" [ref=e16]\n- textbox "Second" [ref=e17]'}]});
const parseFailure={isError:true,content:[{type:'text',text:'### Error\nError: locator.fill: Unknown engine "ref" while parsing selector ref=e17'}]};
const staleFailure={isError:true,content:[{type:'text',text:'### Error\nError: Ref f4e278 not found in the current page snapshot. Try capturing new snapshot.'}]};
const type=(ref,text)=>({name:'browser_type',arguments:{ref,text}});
const tools=[
 {name:'browser_type',inputSchema:{type:'object',properties:{ref:{type:'string'},text:{type:'string'}},required:['ref','text'],additionalProperties:false}},
 {name:'browser_click',inputSchema:{type:'object',properties:{ref:{type:'string'}},required:['ref'],additionalProperties:false}},
 {name:'browser_verify_text_visible',inputSchema:{type:'object',properties:{text:{type:'string'}},required:['text'],additionalProperties:false}},
 {name:'browser_snapshot',inputSchema:{type:'object',properties:{},additionalProperties:false}}
];
function fixture({actor,call,source,review,assertAccess,deadlineMs,navigation=native(goto),onObservation,onProgress,maxCallsPerSection,catalog=tools,parameterBindings,steps=[{id:'current',step_order:1,step_type:'web',action:'Exercise the known fields and verify their values',expected_result:'Saved is visible'}]}={}){
 const calls=[],requests=[],saved=[];let actors=0,closed=0;
 const run=()=>buildWithUpstreamPlaywright({steps,startUrl,interactive:true,parameterBindings,
  browser:{tools:catalog,call:async(name,args)=>{calls.push({name,args});return name==='browser_navigate'
   ?typeof navigation==='function'?navigation(args):navigation:call(name,args,calls);},close:async()=>{closed++;}},
  complete:async request=>{
   requests.push(request);
   if(request.phase==='upstream_browser_actor')return actor(request,++actors);
   if(request.phase==='upstream_prerequisite_review')return review(request);
   if(request.phase==='upstream_source')return typeof source==='function'?source(request):{automation_code:source};
   const payload=JSON.parse(request.prompt.slice(request.prompt.indexOf('{"task":')));
   return {schema:'hellotest.playwrightInstructionMapping.v1',steps:payload.steps.map(step=>({step_id:step.step_id,source_sha256:step.source_sha256,instructions:step.operations.map(op=>({operation_id:op.operation_id,kind:op.kind,depth:op.depth,label:'Native operation',args:[]}))}))};
  },validate:inspectExecutablePlan,onSection:async update=>saved.push(update),assertAccess,deadlineMs,onObservation,onProgress,maxCallsPerSection});
 return {run,calls,requests,saved,get actors(){return actors;},get closed(){return closed;}};
}

test('bare native ref correction is a new model decision and never a host rewrite or replay',async()=>{
 const f=fixture({actor:(request,count)=>{
  assert.match(JSON.parse(request.prompt).completion,/refs as bare/);assert.match(request.prompt,/browser_fill_form/);
  if(count===1)return {tool:type('ref=e16','Ada')};
  if(count===2){assert.match(request.prompt,/Unknown engine/);return {tool:type('e16','Ada')};}
  return {done:true};
 },call:async(_name,args)=>args.ref==='ref=e16'?parseFailure:native(fill('First','Ada')),source:[goto,fill('First','Ada'),verify].join('\n')});
 const result=await f.run();
 assert.deepEqual(f.calls.filter(call=>call.name==='browser_type').map(call=>call.args.ref),['ref=e16','e16']);
 assert.equal(result.side_effects.browser_actions,1);assert.equal(f.actors,3);assert.equal(f.saved.length,1);assert.equal(f.closed,1);
});

test('an exact pinned pre-action stale-ref failure permits a fresh read and one newly planned click',async()=>{
 const click='await page.getByRole("link",{name:"Product",exact:true}).click();';
 const f=fixture({actor:(request,count)=>{
  if(count===1)return {tool:{name:'browser_click',arguments:{ref:'f4e278'}}};
  const packet=JSON.parse(request.prompt);
  if(count===2){
   assert.match(request.prompt,/Ref f4e278 not found/);
   assert.equal(packet.host_feedback.code,'AUTOMATION_UPSTREAM_STALE_REFERENCE');
   assert.equal(packet.host_feedback.refresh_status,'observed');
   assert.equal(packet.latest_observation.tool,'browser_snapshot');
   return {tool:{name:'browser_click',arguments:{ref:'f4e278'}}};
  }
  if(count===3){assert.match(packet.host_feedback.message,/No request was dispatched/);assert.match(request.prompt,/f4e300/);return {tool:{name:'browser_click',arguments:{ref:'f4e300'}}};}
  return {done:true};
 },call:async(name,args)=>name==='browser_snapshot'?{content:[{type:'text',text:'### Snapshot\n- link "Product" [ref=f4e300]'}]}:args.ref==='f4e278'?staleFailure:native(click),source:[goto,click,verify].join('\n')});
 const result=await f.run();
 assert.deepEqual(f.calls.map(call=>[call.name,call.args.ref]),[['browser_navigate',undefined],['browser_click','f4e278'],['browser_snapshot',undefined],['browser_click','f4e300']]);
 assert.equal(result.side_effects.browser_actions,1);assert.equal(f.saved.length,1);
 assert.equal((f.saved[0].automation_code.match(/\.click\(/g)||[]).length,1);
});

test('a corrected decision cannot dispatch the same confirmed action again',async()=>{
 const click='await page.getByRole("button",{name:"Save",exact:true}).click();';
 const submit={name:'browser_click',arguments:{ref:'e16'}};
 const check={name:'browser_verify_text_visible',arguments:{text:'Saved'}};
 const f=fixture({steps:[{id:'current',step_order:1,step_type:'web',action:'Click Save',expected_result:'Saved is visible'}],actor:(request,count)=>{
  if(count<=2)return {tool:submit};
  if(count===3){
   assert.equal(JSON.parse(request.prompt).host_feedback.code,'AUTOMATION_UPSTREAM_ACTION_ALREADY_CONFIRMED');
   return {tool:check};
  }
  return {done:true};
 },call:async name=>native(name==='browser_click'?click:verify),source:[goto,click,verify].join('\n')});
 const result=await f.run();
 assert.deepEqual(f.calls.map(item=>item.name),['browser_navigate','browser_click','browser_verify_text_visible']);
 assert.deepEqual(result.browser_evidence.sections,[{step_id:'current',native_check_attempt_count:1,native_check_error_count:0,
  native_check_success_after_last_action_count:1,expected_result_evidence:'native_check_observed'}]);
});

test('a changed ref, description and explicit click defaults preserve one confirmed submission',async()=>{
 const step={id:'current',step_order:1,step_type:'web',action:'Click the "Save twice" button',expected_result:'Saved is visible'};
 const save='await page.getByRole("button",{name:"Save twice",exact:true}).click();';
 const observed=(code,ref)=>({content:[{type:'text',text:native(code).content[0].text+`\n### Snapshot\n- button "Save twice" [ref=${ref}]`}]});
 const click=(target,element,more={})=>({tool:{name:'browser_click',arguments:{target,element,...more}}});
 const catalog=tools.map(tool=>tool.name==='browser_click'?{...tool,inputSchema:{type:'object',properties:{target:{type:'string'},element:{type:'string'},button:{type:'string'},doubleClick:{type:'boolean'}},required:['target']}}:tool);
 const f=fixture({catalog,steps:[step],navigation:observed(goto,'e16'),actor:(request,count)=>{
  if(count===1)return click('e16','Save');
  if(count===2)return click('e116','Save again',{button:'left',doubleClick:false});
  if(count===3){assert.equal(JSON.parse(request.prompt).host_feedback.code,'AUTOMATION_UPSTREAM_ACTION_ALREADY_CONFIRMED');return {tool:{name:'browser_verify_text_visible',arguments:{text:'Saved'}}};}
  return {done:true};
 },call:async name=>name==='browser_click'?observed(save,'e116'):native(verify),source:[goto,save,verify].join('\n')});
 await f.run();
 assert.deepEqual(f.calls.filter(call=>call.name==='browser_click').map(call=>call.args.target),['e16']);
 assert.equal((f.saved[0].automation_code.match(/\.click\(/g)||[]).length,1);
});

test('a recycled ref can select a distinct row with the same visible button name',async()=>{
 const clickFor=name=>`await page.getByRole("row",{name:"${name}",exact:true}).getByRole("button",{name:"Save",exact:true}).click();`;
 const observed=(code,name)=>({content:[{type:'text',text:native(code).content[0].text+`\n### Snapshot\n- row "${name}":\n  - button "Save" [ref=e16]`}]});
 const f=fixture({steps:[{id:'current',step_order:1,step_type:'web',action:'Click Save in Order 100 and click Save in Order 200',expected_result:'Saved is visible'}],
  navigation:observed(goto,'Order 100'),actor:(_request,count)=>count<=2?{tool:{name:'browser_click',arguments:{ref:'e16'}}}:{done:true},
  call:async(_name,_args,calls)=>calls.length===2?observed(clickFor('Order 100'),'Order 200'):observed(clickFor('Order 200'),'Order 200'),
  source:[goto,clickFor('Order 100'),clickFor('Order 200'),verify].join('\n')});
 await f.run();
 assert.equal(f.calls.filter(call=>call.name==='browser_click').length,2);
 assert.match(f.saved[0].automation_code,/Order 100/);
 assert.match(f.saved[0].automation_code,/Order 200/);
});

test('a failed final check gets a read-only recovery turn or becomes a blocked draft without replay',async()=>{
 const save='await page.getByRole("button",{name:"Save",exact:true}).click();';
 const click={tool:{name:'browser_click',arguments:{ref:'e16'}}};
 const check={tool:{name:'browser_verify_text_visible',arguments:{text:'Saved'}}};
 for(const outcome of ['recovered','blocked','unrelated']){
  let checks=0;
  const f=fixture({steps:[{id:'current',step_order:1,step_type:'web',action:'Click Save',expected_result:'Saved is visible'}],actor:(request,count)=>{
   if(count===1)return click;
   if(count===2)return check;
   if(count===4){
    const feedback=JSON.parse(request.prompt).host_feedback;
    assert.equal(feedback.code,'AUTOMATION_UPSTREAM_OUTCOME_CHECK_REQUIRED');
    assert.match(feedback.message,/same predicate/);
    assert.ok(!request.nativeTools.some(tool=>tool.name==='browser_click'));
    if(outcome==='recovered')return check;
    if(outcome==='unrelated')return {tool:{name:'browser_verify_text_visible',arguments:{text:'Menu'}}};
    return {tool:{name:'browser_click',arguments:{ref:'e17'}}};
   }
   if(count===5&&outcome==='blocked')assert.equal(JSON.parse(request.prompt).host_feedback.code,'AUTOMATION_UPSTREAM_OUTCOME_RECOVERY_READ_ONLY');
   return {done:true};
  },call:async(name,args)=>name==='browser_click'?native(save):++checks===1?
   {isError:true,content:[{type:'text',text:'### Error\nExpected Saved to be visible'}]}:
   native(args.text==='Menu'?'await expect(page.getByText("Menu")).toBeVisible();':verify),source:[goto,save,verify].join('\n')});
  const built=await f.run();
  assert.equal(built.browser_evidence.sections[0].expected_result_evidence,outcome==='recovered'?'native_check_observed':'blocked');
  assert.equal(built.browser_evidence.live_validation.status,outcome==='recovered'?'observed':'blocked');
  assert.equal(f.calls.filter(call=>call.name==='browser_click').length,1);
  assert.equal(checks,outcome==='blocked'?1:2);
  assert.match(f.saved[0].automation_code,/toHaveText\("Saved"\)/);
 }
});

test('a failed check after the complete named action only permits verification before the actor reports done',async()=>{
 const save='await page.getByRole("button",{name:"Save",exact:true}).click();';
 const target={tool:{name:'browser_click',arguments:{ref:'e16'}}};
 const check={tool:{name:'browser_verify_text_visible',arguments:{text:'Saved'}}};
 const f=fixture({steps:[{id:'current',step_order:1,step_type:'web',action:'Click Save and verify the saved status',expected_result:'Saved is visible'}],
  actor:(request,turn)=>{
   if(turn===1)return target;
   if(turn===2)return check;
   if(turn===3){
    assert.ok(!request.nativeTools.some(tool=>tool.name==='browser_click'));
    return {tool:{name:'browser_click',arguments:{ref:'e17'}}};
   }
   if(turn===4){
    assert.equal(JSON.parse(request.prompt).host_feedback.code,'AUTOMATION_UPSTREAM_OUTCOME_RECOVERY_READ_ONLY');
    return check;
   }
   return {done:true};
  },call:async(name,_args,calls)=>name==='browser_click'?native(save):calls.filter(call=>call.name==='browser_verify_text_visible').length===1
   ?{isError:true,content:[{type:'text',text:'### Error\nText not found'}]}:native(verify),source:[goto,save,verify].join('\n')});
 const result=await f.run();
 assert.deepEqual(f.calls.map(call=>call.name),['browser_navigate','browser_click','browser_verify_text_visible','browser_verify_text_visible']);
 assert.equal(result.browser_evidence.sections[0].expected_result_evidence,'native_check_observed');
});

test('the live Engineer ranks current observed targets and shifts to verification after the confirmed action', async () => {
 const open = 'await page.getByRole("button",{name:"Edit",exact:true}).click();';
 const click = 'await page.getByRole("button",{name:"Save: profile",exact:true}).click();';
 const withSnapshot = (code, body) => ({content:[{type:'text',text:`### Ran Playwright code\n\x60\x60\x60js\n${code}\n\x60\x60\x60\n### Snapshot\n\x60\x60\x60yaml\n${body}\n\x60\x60\x60`}]});
 const f = fixture({
  steps:[{id:'current',step_order:1,step_type:'web',action:'Click Save profile',expected_result:'Profile saved is visible'}],
  navigation:withSnapshot(goto, '- button "Edit" [ref=e1]'),
  actor:(request,count)=>{
   const candidates=JSON.parse(request.prompt).next_action_candidates?.ranked;
   if(count===1){
    assert.equal(candidates,undefined);
    return {tool:{name:'browser_click',arguments:{ref:'e1'}}};
   }
   if(count===2){
    assert.deepEqual(candidates,[{ref:'e3',role:'button',name:'Save: profile',tool_hint:'browser_click'}]);
    return {tool:{name:'browser_click',arguments:{ref:'e3'}}};
   }
   if(count===3){
    assert.deepEqual(candidates,[{ref:'e4',role:'status',name:'Profile saved',tool_hint:'browser_verify_text_visible'}]);
    return {tool:{name:'browser_verify_text_visible',arguments:{text:'Profile saved'}}};
   }
   return {done:true};
  },
  call:async (name,args)=>name==='browser_click'
   ?args.ref==='e1'?withSnapshot(open,[`- 'main "Work: profile" [ref=e8]':`, '  - button "Save profile" [disabled] [ref=e1]', '  - button "Save draft" [ref=e2]', `  - 'button "Save: profile" [ref=e3]'`].join('\n'))
    :withSnapshot(click,'- status "Profile saved" [ref=e4]')
   :native(verify),
  source:[goto,open,click,verify].join('\n')
 });
 await f.run();
 assert.deepEqual(f.calls.map(call=>call.name),['browser_navigate','browser_click','browser_click','browser_verify_text_visible']);
 assert.equal(f.saved.length,1);
});

test('the Engineer dispatches exact manual targets in order and rejects premature completion', async () => {
 const click = ref => ({tool:{name:'browser_click',arguments:{ref}}});
 const open = 'await page.getByRole("button",{name:"Review and submit",exact:true}).click();';
 const nativeSave = 'await page.getByRole("dialog",{name:"Shipping"}).getByRole("button").click();';
 const save = 'await page.getByRole("dialog",{name:"Shipping",exact:true}).getByRole("button",{name:"Confirm",exact:true}).click();';
 const observed = (code, nodes) => ({content:[{type:'text',text:`${native(code).content[0].text}\n### Snapshot\n${nodes}`}]});
 const page = '- button "Review and submit" [ref=e1]\n- dialog "Shipping":\n  - button "Confirm" [ref=e2]';
 const f=fixture({steps:[{id:'current',step_order:1,step_type:'web',action:'Click “Review and submit” button and then click “Confirm” button in “Shipping” dialog',expected_result:'Saved is visible'}],
  navigation:observed(goto,page),actor:(request,count)=>{
   const packet=JSON.parse(request.prompt);
   const state=packet.current_section_actions;
   if(count===1){assert.deepEqual(state.remaining.map(action=>action.target),['Review and submit','Confirm']);return click('e2');}
   if(count===2){assert.equal(packet.host_feedback.code,'AUTOMATION_UPSTREAM_AUTHORED_ACTION_TARGET_MISMATCH');return click('e1');}
   if(count===3){assert.equal(state.confirmed,1);return {done:true};}
   if(count===4){assert.equal(packet.host_feedback.authored_action.context.name,'Shipping');return click('e2');}
   assert.equal(state.confirmed,2);
   if(count===5)return {tool:{name:'browser_verify_text_visible',arguments:{text:'Saved'}}};
   return {done:true};
  },call:async(name,args)=>name==='browser_click'?observed(args.ref==='e1'?open:nativeSave,page):native(verify),source:request=>{
   const packet=JSON.parse(request.prompt);
   assert.equal(packet.confirmed_authored_actions,2);
   assert.match(packet.native_emitted_code,/getByRole\("dialog", \{ name: "Shipping", exact: true \}\)\.getByRole\("button", \{ name: "Confirm", exact: true \}\)/);
   return {automation_code:[goto,open,save,verify].join('\n')};
  }});
 const built=await f.run();
 assert.deepEqual(f.calls.filter(call=>call.name==='browser_click').map(call=>call.args.ref),['e1','e2']);
 assert.equal(built.side_effects.browser_actions,2);
 assert.ok(f.saved[0].automation_code.includes(save));
});

test('native scoped click stays unchanged without an exact observed dialog match', () => {
 const {authoredActionRequirements,normalizeConfirmedDialogClick}=require('../../backend/lib/upstream/automationUpstreamAuthoredActions');
 const [required]=authoredActionRequirements('Click the "Create user" button in the "Create user" dialog.');
 const code='await page.getByRole("dialog", {name:"Create user"}).getByRole("button").click();';
 const target={ref:'e2',role:'button',name:'Create user',context:[{role:'dialog',name:'Create user'}]};
 const args={ref:'e2'};
 const normalize=(overrides={})=>normalizeConfirmedDialogClick({required,args,code,observedTargets:[target],fullTargets:[target],...overrides});
 assert.notEqual(normalize(),code);
 assert.equal(normalize({fullTargets:[]}),code);
 assert.equal(normalize({fullTargets:[{...target,ref:'e3'}]}),code);
 assert.equal(normalize({fullTargets:[target,{...target,ref:'e3'}]}),code);
 const afterNavigation={...target,ref:'f2e2'};
 assert.notEqual(normalize({args:{ref:'f2e2'},observedTargets:[afterNavigation],fullTargets:[afterNavigation]}),code);
 assert.equal(normalize({args:{ref:'f2e2'},observedTargets:[afterNavigation],fullTargets:[{...afterNavigation,in_frame:true}]}),code);
 assert.equal(normalize({observedTargets:[{...target,context:[]}]}),code);
 const otherDialog=code.replace('name:"Create user"','name:"Invite user"');
 assert.equal(normalize({code:otherDialog}),otherDialog);
});

test('an observed native select label is verified as option text without checking raw value or replaying selection',async()=>{
 const ref='f2e1';
 const page = selected => [
  '- dialog "Create user":',
  `  - combobox "Role" [ref=${ref}]:`,
  `    - option "member"${selected ? ' [selected]' : ''}`,
  `    - option "reviewer"${selected ? '' : ' [selected]'}`,
 ].join('\n');
 const observed=(code,selected)=>({content:[{type:'text',text:`${native(code).content[0].text}\n### Snapshot\n${page(selected)}`}]});
 const selectSource='await page.getByRole("combobox",{name:"Role",exact:true}).selectOption({label:"member"});';
 const rawSource='await expect(page.getByRole("combobox",{name:"Role",exact:true})).toHaveValue("r2");';
 const select={tool:{name:'browser_select_option',arguments:{target:ref,values:['member']}}};
 const verify=value=>({tool:{name:'browser_verify_value',arguments:{target:ref,value}}});
 const catalog=[...tools,
  {name:'browser_select_option',inputSchema:{type:'object',required:['target','values'],properties:{target:{type:'string'},values:{type:'array'}}}},
  {name:'browser_verify_value',inputSchema:{type:'object',required:['target','value'],properties:{target:{type:'string'},value:{type:'string'}}}}];
 for(const machineValue of [false,true]){
  let sourceAttempts=0;
  const f=fixture({catalog,navigation:observed(goto,false),
   steps:[{id:'current',step_order:1,step_type:'web',action:'Select the existing member role for the new user',
    expected_result:machineValue?'The Role field value equals "r2".':'The role selection shows the member role chosen.'}],
   actor:(request,count)=>{
    if(count===1)return select;
    const packet=JSON.parse(request.prompt);
    if(count===2){
     assert.equal(packet.selected_option_label_evidence?.label,machineValue?undefined:'member');
     return verify(machineValue?'r2':'member');
    }
    if(!machineValue)assert.equal(packet.host_feedback.code,'AUTOMATION_UPSTREAM_SELECTED_OPTION_LABEL_OBSERVED');
    return {done:true};
   },call:async name=>name==='browser_select_option'?observed(selectSource,true):native(rawSource),
   source:request=>{
    const packet=JSON.parse(request.prompt);
    assert.equal(Boolean(packet.selected_option_label_assertion),!machineValue);
    if(!machineValue&&++sourceAttempts===1)return {automation_code:[goto,selectSource,rawSource.replace('"r2"','"member"')].join('\n')};
    if(!machineValue)assert.match(packet.feedback,/visible selected option/);
    return {automation_code:[goto,selectSource,machineValue?rawSource:''].filter(Boolean).join('\n')};
   }});
  const built=await f.run();
  assert.equal(built.side_effects.browser_actions,1);
  assert.deepEqual(f.calls.map(call=>call.name),['browser_navigate','browser_select_option',...(machineValue?['browser_verify_value']:[])]);
  const source=f.saved[0].automation_code;
  if(machineValue){
   assert.ok(source.includes(rawSource));
   assert.doesNotMatch(source,/option:checked/);
  }else{
   assert.equal(sourceAttempts,2);
   assert.match(source,/getByRole\("dialog", \{ name: "Create user", exact: true \}\).*\.locator\("option:checked"\)\)\.toHaveText\("member"\)/);
   assert.doesNotMatch(source,/toHaveValue/);
   assert.equal(built.browser_evidence.sections[0].selected_option_label_observed,true);
   assert.equal(built.browser_evidence.sections[0].expected_result_evidence,'native_check_observed');
  }
 }
});

test('the post-save Selected user region proves the written role label while preserving its independent summary check', async () => {
 const {selectedOptionLabelOutcome,selectedOptionLabelSource,missingAuthoredOutcomes,selectedControlHasInvalidLabelCheck}=require('../../backend/lib/upstream/automationUpstreamOutcome');
 const {nativeSnapshotTargets}=require('../../backend/lib/upstream/automationUpstreamNextActions');
 const step={id:'current',step_order:7,step_type:'web',action:'Select Create user within the dialog to save the new user.',
  expected_result:'After saving, the visible Selected user region shows name @t.user_name, email @t.user_email, role member, and Password sign-in.'};
 const select='      - combobox "Role" [ref=f2e530]:\n        - option "member" [selected]';
 const snapshot='### Snapshot\n- main [ref=f2e1]:\n  - region [ref=f2e499]:\n    - heading "Selected user" [ref=f2e500]\n    - generic "Details" [ref=f2e506]:\n'+select;
 const parseSnapshot=text=>nativeSnapshotTargets({content:[{type:'text',text}]},{options:true,states:true});
 const proof=selectedOptionLabelOutcome({step,nodes:parseSnapshot(snapshot),afterOtherAction:true});
 assert.deepEqual(proof.region,{name:'Selected user',by_heading:true});
 assert.equal(proof.ref,'f2e530');
 assert.equal(proof.substitutes_bare_text_check,undefined);
 const scopedCheck=selectedOptionLabelSource(proof);
 assert.match(scopedCheck,/getByRole\("region"\)\.filter\(\{ has: page\.getByRole\("heading", \{ name: "Selected user", exact: true \}\) \}\)/);
 assert.deepEqual(missingAuthoredOutcomes(scopedCheck,[proof]),[]);
 assert.equal(selectedControlHasInvalidLabelCheck('await expect(page.getByRole("combobox",{name:"Role"})).toHaveValue("member");',proof),true);
 assert.equal(selectedControlHasInvalidLabelCheck('await expect(page.getByRole("combobox",{name:"Role"})).toHaveValue(params["t.role_id"]);',proof),false);
 for(const wrong of [snapshot.replace('    - generic "Details" [ref=f2e506]:','  - region [ref=f2e506]:'),
  snapshot+'\n'+select.replace('f2e530','f2e531'),snapshot.replace(' [selected]','')]){
  assert.equal(selectedOptionLabelOutcome({step,nodes:parseSnapshot(wrong),afterOtherAction:true}),null);
 }
 assert.equal(selectedOptionLabelOutcome({step:{...step,expected_result:step.expected_result.replace('role member','role value member')},nodes:parseSnapshot(snapshot),afterOtherAction:true}),null);

 const submit='await page.getByRole("dialog",{name:"Create user",exact:true}).getByRole("button",{name:"Create user",exact:true}).click();';
 const summary='await expect(page.getByText("member · Password sign-in",{exact:true})).toBeVisible();';
 const verifyValue={name:'browser_verify_value',inputSchema:{type:'object',properties:{target:{type:'string'},value:{type:'string'}},required:['target','value']}};
 const f=fixture({catalog:[...tools,verifyValue],steps:[step],source:[goto,submit,summary].join('\n'),actor:(request,turn)=>{
  if(turn===1)return {tool:{name:'browser_click',arguments:{ref:'e16'}}};
  if(turn===2)return {tool:{name:'browser_verify_value',arguments:{target:'f2e530',value:'member'}}};
  if(turn===3){
   assert.equal(JSON.parse(request.prompt).host_feedback.code,'AUTOMATION_UPSTREAM_SELECTED_OPTION_LABEL_OBSERVED');
   return {tool:{name:'browser_verify_text_visible',arguments:{text:'member · Password sign-in'}}};
  }
  return {done:true};
 },call:async name=>name==='browser_click'?{content:[{type:'text',text:`${native(submit).content[0].text}\n${snapshot}`}]}:native(summary)});
 const result=await f.run();
 assert.deepEqual(f.calls.map(call=>call.name),['browser_navigate','browser_click','browser_verify_text_visible']);
 assert.equal(result.browser_evidence.live_validation.status,'observed');
 assert.ok(f.saved[0].automation_code.includes(summary));
 assert.ok(f.saved[0].automation_code.includes(scopedCheck));
});

test('selected-label proof excludes negative intent, stale option ownership and duplicate scoped controls',()=>{
 const {selectedOptionLabelOutcome}=require('../../backend/lib/upstream/automationUpstreamOutcome');
 const context=[{role:'dialog',name:'Create user'}];
 const control={ref:'e3',role:'combobox',name:'Role',context};
 const option={role:'option',name:'member',selected:true,choice_owner:'e3'};
 const step={action:'Select the existing member role for the new user',expected_result:'The role selection shows the member role chosen'};
 const args={step,label:'member',actedControl:control,nodes:[control,option]};
 assert.equal(selectedOptionLabelOutcome(args).expected.literal,'member');
 assert.equal(selectedOptionLabelOutcome({...args,step:{...step,expected_result:'The role selection does not show member selected'}}),null);
 assert.equal(selectedOptionLabelOutcome({...args,nodes:[control,{...option,choice_owner:'e4'}]}),null);
 assert.equal(selectedOptionLabelOutcome({...args,nodes:[control,option,{...control,ref:'e4'}]}),null);
});

test('main-document ref prefixes after navigation do not authorize top-level assertions for a real iframe',()=>{
 const {nativeSnapshotTargets}=require('../../backend/lib/upstream/automationUpstreamNextActions');
 const {selectedOptionLabelOutcome}=require('../../backend/lib/upstream/automationUpstreamOutcome');
 const page='- main [ref=f2e1]:\n  - combobox "Role" [ref=f2e2]:\n    - option "member" [selected]\n  - iframe [ref=f2e3]:\n    - document [ref=f3e1]:\n      - combobox "Role" [ref=f3e2]:\n        - option "member" [selected]';
 const nodes=nativeSnapshotTargets({content:[{type:'text',text:'### Snapshot\n'+page}]},{options:true,states:true});
 const main=nodes.find(node=>node.ref==='f2e2');
 const nested=nodes.find(node=>node.ref==='f3e2');
 assert.equal(main.in_frame,undefined);
 assert.equal(nested.in_frame,true);
 const step={action:'Choose the existing member role.',expected_result:'The role selection shows the member role selected.'};
 assert.equal(selectedOptionLabelOutcome({step,label:'member',actedControl:nested,nodes}),null);
 assert.equal(selectedOptionLabelOutcome({step,label:'member',actedControl:main,nodes}),null,'duplicate names do not establish a unique control');
 assert.equal(selectedOptionLabelOutcome({step,label:'member',actedControl:main,nodes:nodes.filter(node=>!node.in_frame)}).ref,'f2e2');
});

test('the unchanged project type label is proven after opening its dialog or in a separate read-only step',async()=>{
 const label='Private — only you';
 const selectSnapshot=[
  '- dialog "Create Project":',
  '  - combobox "Project type" [ref=e2]:',
  `    - option "${label}" [selected]`,
  '    - option "Public — invite workspace users"',
 ].join('\n');
 const observed=(code,snapshot)=>({content:[{type:'text',text:`${native(code).content[0].text}\n### Snapshot\n${snapshot}`}]});
 const open='await page.getByRole("button", {name:"Create New Project",exact:true}).click();';
 const catalog=[...tools,{name:'browser_verify_value',inputSchema:{type:'object',required:['target','value'],properties:{target:{type:'string'},value:{type:'string'}}}}];
 for(const opening of [false,true]){
  let sourceAttempts=0;
  const f=fixture({catalog,navigation:observed(goto,opening?'- button "Create New Project" [ref=e1]':selectSnapshot),
   steps:[{id:'current',step_order:1,step_type:'web',
    action:opening?'Choose Create New Project.':`Retain the ${label} project type (do not change visibility).`,
    expected_result:opening?`A new project creation form opens showing fields Project name and Project description, the project type set to ${label}, and an application editor with App Name, platform type Web, and actions Add application and Create Project`:`The project type remains set to ${label}.`}],
   actor:(request,count)=>{
    if(opening&&count===1)return {tool:{name:'browser_click',arguments:{ref:'e1'}}};
    const packet=JSON.parse(request.prompt);
    assert.equal(packet.selected_option_label_evidence?.label,label);
    if(count===Number(opening)+1)return {tool:opening?{name:'browser_verify_text_visible',arguments:{text:label}}:
     {name:'browser_verify_value',arguments:{target:'e2',value:label}}};
    if(count===Number(opening)+2){
     assert.equal(packet.host_feedback?.code,'AUTOMATION_UPSTREAM_SELECTED_OPTION_LABEL_OBSERVED');
     if(opening)return {tool:{name:'browser_verify_text_visible',arguments:{text:'Add application'}}};
    }
    return {done:true};
   },call:async (name,args)=>{
    if(name==='browser_click')return observed(open,selectSnapshot);
    assert.equal(name,'browser_verify_text_visible');
    assert.equal(args.text,'Add application');
    return native('await expect(page.getByText("Add application", {exact:true})).toBeVisible();');
   },source:request=>{
    const packet=JSON.parse(request.prompt);
    const prefix=opening?[goto,open].join('\n'):goto;
    if(opening){
     if(sourceAttempts>0)assert.match(packet.feedback,/static selected attribute/);
     const attribute=['selected','aria-selected'][sourceAttempts++];
     if(attribute)return {automation_code:prefix+
      `\nawait expect(page.getByRole("combobox", {name:"Project type"}).getByRole("option", {name:${JSON.stringify(label)}, exact:true})).toHaveAttribute(${JSON.stringify(attribute)}, ${JSON.stringify(attribute==='selected'?'':'true')});`};
    }
    return {automation_code:prefix};
   }});
  const built=await f.run();
  assert.deepEqual(f.calls.map(call=>call.name),['browser_navigate',...(opening?['browser_click','browser_verify_text_visible']:[])]);
  assert.match(f.saved[0].automation_code,/getByRole\("dialog", \{ name: "Create Project", exact: true \}\).*\.locator\("option:checked"\)\)\.toHaveText\("Private — only you"\)/);
  assert.doesNotMatch(f.saved[0].automation_code,/toHaveAttribute/);
  assert.equal(built.browser_evidence.sections[0].selected_option_label_observed,true);
 }
});

test('a selected option receipt cannot satisfy separately requested standalone text',()=>{
 const {selectedOptionLabelOutcome}=require('../../backend/lib/upstream/automationUpstreamOutcome');
 const label='Private — only you';
 const control={ref:'e2',role:'combobox',name:'Project type',context:[]};
 const option={role:'option',name:label,selected:true,choice_owner:'e2'};
 const payload={nodes:[control,option],afterOtherAction:true};
 for(const expected_result of [
  `The form opens with the Project type set to ${label}. The banner independently shows ${label}.`,
  `The form opens with the Project type set to ${label} visible outside the selection.`
 ]){
  const proof=selectedOptionLabelOutcome({...payload,step:{action:'Choose Create New Project',expected_result}});
  assert.equal(proof?.expected.literal,label);
  assert.equal(proof.substitutes_bare_text_check,undefined);
 }
 assert.equal(selectedOptionLabelOutcome({...payload,step:{action:'Choose Create New Project',
  expected_result:`The Project type set to ${label} has the selected HTML attribute.`}}),null);
});

test('a leading selected label proves only the exact owned native choice in a grouped form expectation',()=>{
 const {selectedOptionLabelOutcome,selectedOptionLabelSource}=require('../../backend/lib/upstream/automationUpstreamOutcome');
 const label='Private — only you';
 const control={ref:'e2',role:'combobox',name:'Project type',context:[{role:'dialog',name:'Create Project'}]};
 const option={role:'option',name:label,selected:true,choice_owner:'e2'};
 const platform={role:'button',name:'Select platform type for application 1: Web',ref:'e3'};
 const step={action:'Open the project creation form',
  expected_result:`The project creation form opens with the ${label} project type selected and a single application editor row present with platform type set to Web.`};
 const proof=selectedOptionLabelOutcome({step,nodes:[control,option,platform],afterOtherAction:true});
 assert.equal(proof?.target,'Project type');
 assert.equal(proof?.expected.literal,label);
 assert.equal(proof?.substitutes_bare_text_check,true);
 const native=selectedOptionLabelSource(proof);
 assert.match(native,/dialog.*Create Project.*combobox.*Project type.*option:checked.*toHaveText/);
 assert.doesNotMatch(native,/Web|toHaveCount/);
 for(const nodes of [[control,platform],[control,{...option,selected:false},platform],
  [control,{...option,choice_owner:'e3'},platform],[control,{...control,ref:'e4'},option,platform]]){
  assert.equal(selectedOptionLabelOutcome({step,nodes,afterOtherAction:true}),null);
 }
 const independent={...step,expected_result:`${step.expected_result} The summary also displays ${label}.`};
 assert.equal(selectedOptionLabelOutcome({step:independent,nodes:[control,option,platform],afterOtherAction:true}).substitutes_bare_text_check,undefined);
 const preselected={...step,expected_result:`The form opens with Project type "${label}" preselected and one Web application row.`};
 const preselectedProof=selectedOptionLabelOutcome({step:preselected,nodes:[control,option,platform],afterOtherAction:true});
 assert.deepEqual(preselectedProof,proof);
 assert.equal(selectedOptionLabelOutcome({step:{...preselected,expected_result:preselected.expected_result.replace('preselected','not preselected')},
  nodes:[control,option,platform],afterOtherAction:true}),null);
});

test('a literal privacy label remains independently verifiable alongside protected editor inputs',()=>{
 const {selectedOptionLabelOutcome}=require('../../backend/lib/upstream/automationUpstreamOutcome');
 const label='Private — only you';
 const control={ref:'e2',role:'combobox',name:'Project type',context:[]};
 const option={role:'option',name:label,selected:true,choice_owner:'e2'};
 const step={
  action:'On the creation form, enter Project name = @t.project_name and Project description = @t.project_description, and confirm the project type remains Private — only you',
  expected_result:'Project name shows @t.project_name, Project description shows @t.project_description, and the project type indicates Private — only you'
 };
 const observed={nodes:[control,option],afterOtherAction:true};
 const proof=selectedOptionLabelOutcome({...observed,step});
 assert.equal(proof.expected.literal,label);
 assert.equal(proof.substitutes_bare_text_check,true);
 assert.equal(selectedOptionLabelOutcome({...observed,step:{...step,expected_result:'The project type indicates @t.Private'} }),null);
 assert.equal(selectedOptionLabelOutcome({...observed,step:{...step,action:'Choose Private — only you from the Project type dropdown'} }),null);
});

test('a later text write refreshes previously proven select evidence at most once',async()=>{
 const label='Private — only you';
 const snapshot=selected=>`- textbox "Project name" [ref=e7]\n- textbox "Project description" [ref=e8]\n- combobox "Project type" [ref=e9]:\n  - option "${label}"${selected?' [selected]':''}\n  - option "Public"${selected?'':' [selected]'}`;
 const nav={content:[{type:'text',text:`${native(goto).content[0].text}\n### Snapshot\n${snapshot(true)}`}]};
 for(const stillSelected of [true,false]){
  let reads=0;
  const f=fixture({navigation:nav,steps:[{id:'details',step_order:1,step_type:'web',
   action:'Fill "Project name" with "HelloTest QA" and confirm the Project type remains Private — only you and fill "Project description" with "Fictional editor text"',
   expected_result:'The Project type indicates Private — only you.'}],
   actor:(request,turn)=>{
    if(turn===1)return {tool:type('e7','HelloTest QA')};
    if(turn===2)return {tool:{name:'browser_snapshot',arguments:{}}};
    if(turn===3)return {tool:{name:'browser_verify_text_visible',arguments:{text:label}}};
    const packet=JSON.parse(request.prompt);
    if(turn===4){
     assert.equal(packet.host_feedback.code,'AUTOMATION_UPSTREAM_SELECTED_OPTION_LABEL_OBSERVED');
     return {tool:type('e8','Fictional editor text')};
    }
    if(turn===5)return {tool:{name:'browser_verify_text_visible',arguments:{text:label}}};
    if(turn===6&&stillSelected)assert.equal(packet.host_feedback.code,'AUTOMATION_UPSTREAM_SELECTED_OPTION_LABEL_OBSERVED');
    return {done:true};
   },call:async(name,args)=>{
    if(name==='browser_type')return native(fill(args.ref==='e7'?'Project name':'Project description',args.text));
    if(name==='browser_snapshot')return {content:[{type:'text',text:`### Snapshot\n${snapshot(++reads===1||stillSelected)}`}]};
    assert.equal(name,'browser_verify_text_visible');
    assert.equal(args.text,label);
    return {isError:true,content:[{type:'text',text:'### Error\nText not found'}]};
   },source:[goto,fill('Project name','HelloTest QA'),fill('Project description','Fictional editor text'),
    'await expect(page.getByRole("combobox",{name:"Project type",exact:true}).locator("option:checked")).toHaveText("Private — only you");'].join('\n')});
  const built=await f.run();
  assert.equal(reads,2);
  assert.deepEqual(f.calls.map(call=>call.name),['browser_navigate','browser_type','browser_snapshot','browser_type','browser_snapshot',
   ...(stillSelected?[]:['browser_verify_text_visible'])]);
  assert.equal(built.browser_evidence.live_validation.status,stillSelected?'observed':'blocked');
 }
});


test('a choice absence cited from a broad find gets one native scoped inventory before it can block',async()=>{
 const ref='f2e852';
 const selector='await page.getByRole("combobox",{name:"Role",exact:true}).selectOption("member");';
 const expectRole='await expect(page.getByRole("combobox",{name:"Role",exact:true}).locator("option:checked")).toHaveText("member");';
 const broad={content:[{type:'text',text:`### Result\nFound 18 matches for "Role":\n\n- dialog "Create user":\n  - combobox "Role" [ref=${ref}]:\n    - option "Select a role" [selected]\n    - option "admin"\n    - option "AI Engineer"\n    - option "Automation Engineer"\n    ...`}]};
 const scoped=member=>({content:[{type:'text',text:`### Snapshot\n- combobox "Role" [ref=${ref}]:\n  - option "Select a role"${member?'':' [selected]'}\n  - option "admin"\n  - option "AI Engineer"\n  - option "Automation Engineer"${member?'\n  - option "member"':''}`}]});
 const catalog=[...tools.filter(tool=>tool.name!=='browser_snapshot'),
  {name:'browser_find',inputSchema:{type:'object',required:['text'],properties:{text:{type:'string'}}}},
  {name:'browser_snapshot',inputSchema:{type:'object',properties:{target:{type:'string'}},additionalProperties:false}},
  {name:'browser_select_option',inputSchema:{type:'object',required:['target','values'],properties:{target:{type:'string'},values:{type:'array'}}}}];
 const missing=id=>({section_blocker:{kind:'application_blocker',reason:'The required member role is absent.',evidence_ids:[id]}});
 for(const present of [false,true]){
  const f=fixture({catalog,steps:[{id:'current',step_order:1,step_type:'web',
   action:'Choose the existing member role for the new user.',expected_result:'The role selection shows the member role is selected.'}],
   actor:(request,count)=>{
    if(count===1)return {tool:{name:'browser_find',arguments:{text:'Role'}}};
    const packet=JSON.parse(request.prompt);
    if(count===2)return missing(packet.latest_observation.evidence_id);
    if(count===3){
     assert.equal(packet.host_feedback.code,'AUTOMATION_UPSTREAM_AUTHORED_CHOICE_RECHECK');
     assert.equal(packet.latest_observation.tool,'browser_snapshot');
     assert.equal(packet.latest_observation.result.content[0].text.includes('option "member"'),present);
     return present?{tool:{name:'browser_select_option',arguments:{target:ref,values:['member']}}}:missing(packet.latest_observation.evidence_id);
    }
    return {done:true};
   },call:async(name,args)=>{
    if(name==='browser_find')return broad;
    if(name==='browser_snapshot'){assert.deepEqual(args,{target:ref});return scoped(present);}
    return native(selector);
   },source:[goto,selector,expectRole].join('\n')});
  const built=await f.run();
  assert.deepEqual(f.calls.map(call=>call.name),['browser_navigate','browser_find','browser_snapshot',...(present?['browser_select_option']:[])]);
  assert.equal(built.side_effects.browser_actions,Number(present));
  assert.equal(built.browser_evidence.live_validation.status,present?'observed':'blocked');
 }
});

test('a choice focus cannot pick one control out of an ambiguous full inventory',()=>{
 const {focusedAuthoredChoiceTarget}=require('../../backend/lib/upstream/automationUpstreamNextActions');
 const step={action:'Choose the existing member role for the new user.'};
 const role={ref:'e1',name:'Role',role:'combobox'};
 assert.equal(focusedAuthoredChoiceTarget(step,[role]).ref,'e1');
 assert.equal(focusedAuthoredChoiceTarget(step,[role],[role,{...role,ref:'e2'}]),null);
 assert.equal(focusedAuthoredChoiceTarget({action:'Click Create user.'},[role]),null);
});

test('unquoted Add application pins its one exact observed button and prevents adding an unrelated row',async()=>{
 const confirm='f2e1498',add='f2e1499';
 const buttons=`- dialog "Create Project":\n  - button "Add application" [ref=${confirm}]\n  - button "Add App" [ref=${add}]`;
 const click='await page.getByRole("button",{name:"Add application",exact:true}).click();';
 const find={name:'browser_find',inputSchema:{type:'object',properties:{text:{type:'string'}},required:['text']}};
 const f=fixture({catalog:[...tools,find],steps:[{id:'apps',step_order:6,step_type:'web',
  action:'Select Add application to confirm the application row.',
  expected_result:'An application entry for the named application appears in the project list.'}],
  actor:(request,turn)=>{
   if(turn===1)return {tool:{name:'browser_find',arguments:{text:'Add application'}}};
   const packet=JSON.parse(request.prompt);
   if(turn===2)return {tool:{name:'browser_click',arguments:{ref:add}}};
   if(turn===3){
    assert.equal(packet.host_feedback.code,'AUTOMATION_UPSTREAM_AUTHORED_ACTION_TARGET_MISMATCH');
    assert.deepEqual(packet.host_feedback.current_target,{ref:confirm,role:'button',name:'Add application',evidence_id:packet.latest_observation.evidence_id});
    assert.deepEqual(packet.current_section_actions.remaining.map(item=>item.target),['Add application']);
    return {tool:{name:'browser_click',arguments:{ref:confirm}}};
   }
   if(turn===4){
    assert.equal(packet.current_section_actions.confirmed,1);
    assert.equal(request.nativeTools.some(tool=>tool.name==='browser_click'),false);
    return {tool:{name:'browser_click',arguments:{ref:add}}};
   }
   if(turn===5){
    assert.equal(packet.host_feedback.code,'AUTOMATION_UPSTREAM_AUTHORED_PURPOSE_ALREADY_COMPLETED');
    return {tool:{name:'browser_verify_text_visible',arguments:{text:'Fixture app'}}};
   }
   return {done:true};
  },call:async(name,args)=>{
   if(name==='browser_find')return {content:[{type:'text',text:`### Result\nFound 1 match for "Add application":\n\n${buttons}`}]};
   if(name==='browser_snapshot')return {content:[{type:'text',text:`### Snapshot\n${buttons}`}]};
   if(name==='browser_click'){
    assert.equal(args.ref,confirm);
    return {content:[{type:'text',text:`${native(click).content[0].text}\n### Snapshot\n- text: Fixture app\n- button "Add App" [ref=${add}]`}]};
   }
   return native('await expect(page.getByText("Fixture app",{exact:true})).toBeVisible();');
  },source:[goto,click,'await expect(page.getByText("Fixture app",{exact:true})).toBeVisible();'].join('\n')});
 const built=await f.run();
 assert.deepEqual(f.calls.map(call=>call.name),['browser_navigate','browser_find','browser_snapshot','browser_click','browser_verify_text_visible']);
 assert.equal(built.side_effects.browser_actions,1);
 assert.doesNotMatch(f.saved[0].automation_code,/name:"Add App"/);
});

for(const ambiguous of [false,true])test(`a scoped search refreshes the exact pending submit once${ambiguous?' and surfaces ambiguity':''}`,async()=>{
 const stale='f2e1584',current='f2e1602';
 const click='await page.getByRole("button",{name:"Create Project",exact:true}).click();';
 const creationCheck='await expect(page.getByText("Project saved",{exact:true})).toBeVisible();';
 const find={name:'browser_find',inputSchema:{type:'object',properties:{text:{type:'string'}},required:['text']}};
 const page=(code,inventory)=>({content:[{type:'text',text:`${native(code).content[0].text}\n### Snapshot\n${inventory}`}]});
 const button=ref=>`- button "Create Project" [ref=${ref}]`;
 const clickRef=ref=>({tool:{name:'browser_click',arguments:{ref}}});
 const f=fixture({catalog:[...tools,find],maxCallsPerSection:6,
  steps:[{id:'project-save',step_order:8,step_type:'web',action:'Select Create Project to save.',expected_result:'Project saved is visible.'}],
  navigation:page(goto,button(stale)),
  actor:(request,turn)=>{
   const packet=JSON.parse(request.prompt);
   if(turn===1)return {tool:{name:'browser_find',arguments:{text:'Application editor'}}};
   if(turn===2){
    assert.equal(packet.target_observation.tool,'browser_find');
    return clickRef(stale);
   }
   if(ambiguous){
    assert.equal(packet.host_feedback.code,'AUTOMATION_UPSTREAM_AUTHORED_ACTION_TARGET_AMBIGUOUS');
    assert.equal(packet.host_feedback.current_target,undefined);
    return clickRef(current);
   }
   if(turn===3){
    assert.equal(packet.host_feedback.code,'AUTOMATION_UPSTREAM_AUTHORED_ACTION_TARGET_MISMATCH');
    assert.equal(packet.latest_observation.tool,'browser_snapshot');
    assert.deepEqual(packet.host_feedback.current_target,{ref:current,role:'button',name:'Create Project',evidence_id:packet.latest_observation.evidence_id});
    return clickRef(current);
   }
   if(turn===4)return {tool:{name:'browser_verify_text_visible',arguments:{text:'Project saved'}}};
   return {done:true};
  },call:async(name,args)=>{
   if(name==='browser_find')return {content:[{type:'text',text:'### Result\nFound 1 match for "Application editor":\n\n- heading "Application editor" [ref=f2e1583]'}]};
   if(name==='browser_snapshot')return {content:[{type:'text',text:`### Snapshot\n${button(current)}${ambiguous?`\n${button('f2e1603')}`:''}`}]};
   if(name==='browser_click'){
    assert.equal(args.ref,current);
    return page(click,'- text: Project saved');
   }
   return native(creationCheck);
  },source:[goto,click,creationCheck].join('\n')});
 if(ambiguous){
  await assert.rejects(f.run(),{code:'AUTOMATION_DEPENDENCY_MISSING'});
  assert.deepEqual(f.calls.map(call=>call.name),['browser_navigate','browser_find','browser_snapshot']);
  return;
 }
 const built=await f.run();
 assert.deepEqual(f.calls.map(call=>call.name),['browser_navigate','browser_find','browser_snapshot','browser_click','browser_verify_text_visible']);
 assert.equal(built.side_effects.browser_actions,1);
 assert.doesNotMatch(f.saved[0].automation_code,/f2e1584|f2e1602/);
});

test('a purposeful button pin leaves unknown, ambiguous and explicitly multi-action prose unchanged',()=>{
 const {authoredActionRequirements,singlePurposeButtonIntent,uniqueObservedPurposeButton}=require('../../backend/lib/upstream/automationUpstreamAuthoredActions');
 const purpose=singlePurposeButtonIntent('Select Add application to confirm the application row.');
 const exact={role:'button',name:'Add application',ref:'f2e1498'};
 assert.equal(uniqueObservedPurposeButton(purpose,[exact,{...exact,name:'Add App',ref:'f2e1499'}]).target,'Add application');
 assert.equal(uniqueObservedPurposeButton(purpose,[{...exact,name:'Add App'}]),null);
 assert.equal(uniqueObservedPurposeButton(purpose,[exact,{...exact,ref:'f2e1500'}]),null);
 assert.equal(singlePurposeButtonIntent('Click Add application to confirm it and then click Create Project to save.'),null);
 assert.equal(singlePurposeButtonIntent('Select any available application from the dropdown.'),null);
 for(const label of ['"Add application"','“Add application”',"'Add application'",'`Add application`']){
  const quoted=singlePurposeButtonIntent(`Select ${label} to confirm the existing row.`);
  assert.equal(uniqueObservedPurposeButton(quoted,[exact]).target,'Add application');
  assert.equal(uniqueObservedPurposeButton(quoted,[exact,{...exact,role:'option',ref:'f2e1500'}]),null);
  assert.deepEqual(authoredActionRequirements(`Choose the ${label} button to confirm the existing row.`),[
   {id:'action-1',action:'click',target:'Add application',role:'button',tool:'browser_click',exact_name:true}
  ]);
 }
 assert.deepEqual(authoredActionRequirements('Select "Web" in the Platform type dropdown.'),[]);
});

test('a prerequisite reviewed for an unavailable purposeful button can still run',async()=>{
 const authored='await page.getByRole("button",{name:"Add application",exact:true}).click();';
 const prerequisite='await page.getByRole("button",{name:"Expand app editor",exact:true}).click();';
 const snapshot=(code,nodes)=>({content:[{type:'text',text:`${native(code).content[0].text}\n### Snapshot\n${nodes}`}]});
 const f=fixture({steps:[{id:'apps',step_order:1,step_type:'web',action:'Click Add application to confirm the application row.',
  expected_result:'The application row is shown.'}],
  navigation:snapshot(goto,'- button "Add application" [disabled] [ref=e1]\n- button "Expand app editor" [expanded=false] [ref=e2]'),
  actor:(request,turn)=>{
   const packet=JSON.parse(request.prompt);
   if(turn===1)return {prerequisite_request:{target_ref:'e2',evidence_id:packet.prerequisite_review.evidence_id,reason:'Expose the authored app editor action.'}};
   if(turn===2)return {tool:{name:'browser_click',arguments:{ref:'e1'}}};
   return {done:true};
  },
  review:()=>({decision:'allow',necessary_for_current_goal:true,changes_test_intent:false}),
  call:async(_name,args)=>args.ref==='e2'?snapshot(prerequisite,'- button "Add application" [ref=e1]'):
   snapshot(authored,'- status "Application row confirmed"'),
  source:[goto,prerequisite,authored,'await expect(page.getByRole("status")).toHaveText("Application row confirmed");'].join('\n')});
 await f.run();
 assert.deepEqual(f.calls.filter(call=>call.name==='browser_click').map(call=>call.args.ref),['e2','e1']);
});

test('a native dropdown inventory proves an exact available option without selecting it',async()=>{
 const ref='f2e445';
 const snapshot=`- dialog "Create user":\n  - combobox "Role" [ref=${ref}]:\n    - option "admin" [selected]\n    - option "member"\n    - option "QA Member"`;
 const opened='await page.getByRole("combobox",{name:"Role",exact:true}).click();';
 const option='page.getByRole("dialog",{name:"Create user",exact:true}).getByRole("combobox",{name:"Role",exact:true}).getByRole("option",{name:"member",exact:true})';
 const catalogue=[...tools,
  {name:'browser_verify_list_visible',inputSchema:{type:'object',properties:{target:{type:'string'},items:{type:'array'}},required:['target','items']}},
  {name:'browser_verify_element_visible',inputSchema:{type:'object',properties:{role:{type:'string'},accessibleName:{type:'string'}},required:['role','accessibleName']}}];
 let attempts=0;
 const f=fixture({catalog:catalogue,steps:[{id:'roles',step_order:6,step_type:'web',
  action:'Open the role selection within Create user and inspect available roles.',
  expected_result:'The existing member role is available to choose in the role selection.'}],
  actor:(request,turn)=>{
   if(turn===1)return {tool:{name:'browser_click',arguments:{ref}}};
   if(turn===2)return {tool:{name:'browser_verify_list_visible',arguments:{target:ref,items:['member']}}};
   const packet=JSON.parse(request.prompt);
   assert.equal(packet.available_option_evidence?.label,'member');
   assert.equal(packet.host_feedback.code,'AUTOMATION_UPSTREAM_OPTION_AVAILABILITY_OBSERVED');
   if(turn===3)return {tool:{name:'browser_verify_element_visible',arguments:{role:'option',accessibleName:'member'}}};
   return {done:true};
  },call:async name=>{
   if(name==='browser_click')return native(opened);
   assert.equal(name,'browser_snapshot');
   return {content:[{type:'text',text:`### Snapshot\n${snapshot}`}]};
  },source:request=>{
   const packet=JSON.parse(request.prompt);
   assert.equal(packet.available_option_assertions.source.length,2);
   if(++attempts===1)return {automation_code:[goto,opened,`await expect(${option}).toBeVisible();`].join('\n')};
   assert.match(packet.feedback,/option availability/);
   return {automation_code:[goto,opened].join('\n')};
  }});
 const built=await f.run();
 assert.deepEqual(f.calls.map(call=>call.name),['browser_navigate','browser_click','browser_snapshot']);
 assert.equal(built.side_effects.browser_actions,1);
 assert.equal(built.browser_evidence.live_validation.status,'observed');
 assert.equal(built.browser_evidence.sections[0].option_availability_observed,true);
 assert.match(f.saved[0].automation_code,/getByRole\("option", \{ name: "member", exact: true \}\)\)\.toHaveCount\(1\)/);
 assert.match(f.saved[0].automation_code,/getByRole\("option", \{ name: "member", exact: true \}\)\)\.toBeEnabled\(\)/);
 assert.doesNotMatch(f.saved[0].automation_code,/selectOption|option:checked|toBeVisible/);
});

test('availability proof refuses disabled, ambiguous, or differently scoped lookalike options',()=>{
 const {observedOptionAvailability}=require('../../backend/lib/upstream/automationUpstreamOutcome');
 const step={action:'Open the role selection within Create user and inspect available roles.',
  expected_result:'The existing member role is available to choose in the role selection.'};
 const control={role:'combobox',name:'Role',ref:'f2e445',context:[{role:'dialog',name:'Create user'}]};
 const member={role:'option',name:'member',choice_owner:control.ref,selected:false};
 assert.equal(observedOptionAvailability(step,[control,member,{...member,name:'QA Member'}]).option_label,'member');
 assert.equal(observedOptionAvailability(step,[control,{...member,disabled:true}]),null);
 assert.equal(observedOptionAvailability(step,[control,{...member,choice_owner:'f2e55'}]),null);
 assert.equal(observedOptionAvailability(step,[control,{...member,name:'QA Member'}]),null);
 assert.equal(observedOptionAvailability(step,[control,member,member]),null);
 assert.equal(observedOptionAvailability(step,[{...control,in_frame:true},member]),null);
 assert.equal(observedOptionAvailability({...step,expected_result:'The "Member" role is available to choose.'},[control,member]),null);
 assert.equal(observedOptionAvailability({...step,action:'Select the existing member role in the Role dropdown and verify.'},[control,member]),null);
});

test('source rechecks a scoped sign-in shorthand against the full post-fill inventory',async()=>{
 const full='- textbox "Email address" [ref=e7]\n- button "Sign in to HelloTest" [ref=e182]\n- button "Forgot password?" [ref=e185]';
 const find={name:'browser_find',inputSchema:{type:'object',properties:{text:{type:'string'}},required:['text']}};
 const write=fill('Email address','qa@example.test');
 const loose='const signInButton = page.getByRole("button",{name:"Sign in to HelloTest"});\nawait expect(signInButton).toBeEnabled();';
 let attempts=0;
 const f=fixture({catalog:[...tools,find],steps:[{id:'current',step_order:2,step_type:'web',
  action:'Fill "Email address" with "qa@example.test"',
  expected_result:'Email is filled; the Sign in control is enabled'}],
  navigation:{content:[{type:'text',text:`${native(goto).content[0].text}\n### Snapshot\n${full}`}]},
  actor:(_request,turn)=>{
   if(turn===1)return {tool:type('e7','qa@example.test')};
   if(turn===2)return {tool:{name:'browser_find',arguments:{text:'Sign in to HelloTest'}}};
   return {done:true};
  },call:async name=>{
   if(name==='browser_type')return native(write);
   if(name==='browser_find')return {content:[{type:'text',text:'### Result\nFound 1 match for "Sign in to HelloTest":\n\n- button "Sign in to HelloTest" [ref=e182]'}]};
   assert.equal(name,'browser_snapshot');
   return {content:[{type:'text',text:`### Snapshot\n${full}`}]};
  },source:request=>{
   const packet=JSON.parse(request.prompt);
   assert.equal(packet.step.expected_result,'Email is filled; the Sign in control is enabled');
   assert.deepEqual(packet.authored_outcomes.map(item=>[item.authored_target,item.target,item.observed_role,item.exact_name]),
    [['Sign in','Sign in to HelloTest','button',true]]);
   if(++attempts===1)return {automation_code:[goto,write,loose].join('\n')};
   assert.match(packet.feedback,/getByRole\("button", \{ name: "Sign in to HelloTest", exact: true \}\)/);
   return {automation_code:[goto,write,loose.replace('name:"Sign in to HelloTest"','name:"Sign in to HelloTest",exact:true')].join('\n')};
  }});
 await f.run();
 assert.deepEqual(f.calls.map(call=>call.name),['browser_navigate','browser_type','browser_find','browser_snapshot']);
 assert.equal(attempts,2);
 assert.match(f.saved[0].automation_code,/name:"Sign in to HelloTest",exact:true/);
});

test('the Engineer saves the exact dialog assertion from a complete post-click snapshot without another browser action', async () => {
 const action='await page.getByRole("button",{name:"Create user"}).click();';
 const fuzzy='await expect(page.getByRole("dialog").getByRole("button",{name:"Create user"})).toBeVisible();';
 const snapshot='### Snapshot\n- dialog "Create user" [ref=e20]:\n  - button "Close create user dialog" [ref=e21]\n  - button "Create user" [ref=e22] [disabled]';
 const f=fixture({
  steps:[{id:'current',step_order:1,step_type:'web',action:'Open the account creation form',expected_result:'The form displays its submit action.'}],
  actor:(_request,turn)=>turn===1?{tool:{name:'browser_click',arguments:{ref:'e16'}}}:
   turn===2?{tool:{name:'browser_verify_text_visible',arguments:{text:'Create user'}}}:{done:true},
  call:async name=>name==='browser_click'?{content:[{type:'text',text:`${native(action).content[0].text}\n${snapshot}`}]}:native(fuzzy),
  source:[goto,action,fuzzy].join('\n')
 });
 await f.run();
 assert.deepEqual(f.calls.map(call=>call.name),['browser_navigate','browser_click','browser_verify_text_visible']);
 assert.ok(f.saved[0].automation_code.includes(action));
 assert.match(f.saved[0].automation_code,/await expect\(page\.getByRole\("dialog", \{ name: "Create user", exact: true \}\)\.getByRole\("button", \{ name: "Create user", exact: true \}\)\)\.toBeVisible/);
});

test('a scoped snapshot cannot turn an ambiguous named manual action into a mutation or an invented draft', async () => {
 const one = '- row "Order 100":\n  - button "Save" [ref=e16]';
 const two = '- row "Order 200":\n  - button "Save" [ref=e17]';
 const observed = (code,nodes) => ({content:[{type:'text',text:`${native(code).content[0].text}\n### Snapshot\n${nodes}`}]});
 const catalog=tools.map(tool=>tool.name==='browser_snapshot'?{...tool,inputSchema:{type:'object',properties:{depth:{type:'number'}}}}:tool);
 const f=fixture({catalog,steps:[{id:'current',step_order:1,step_type:'web',action:'Click the "Save" button',expected_result:'Saved is visible'}],
  navigation:observed(goto,`${one}\n${two}`),actor:(request,count)=>{
   if(count===1)return {tool:{name:'browser_snapshot',arguments:{depth:2}}};
   if(count===2)return {tool:{name:'browser_click',arguments:{ref:'e16'}}};
   const packet=JSON.parse(request.prompt);
   assert.equal(packet.host_feedback.code,'AUTOMATION_UPSTREAM_AUTHORED_ACTION_TARGET_AMBIGUOUS');
   return {blocked_reason:'The user needs to identify which order to save'};
  },call:async () => observed('',one),source:()=>{assert.fail('An ambiguous live target cannot authorize source generation');}});
 await assert.rejects(f.run(),error=>error.code==='AUTOMATION_DEPENDENCY_MISSING'&&error.blocked_steps[0].required_context.some(text=>text.includes('Disambiguate action-1')));
 assert.deepEqual(f.calls.map(call=>call.name),['browser_navigate','browser_snapshot']);
 assert.equal(f.saved.length,0);
});

test('explicit named action limits are rejected before browser or model dispatch', async () => {
 for(const repeat of [0,21,100]){
  const f=fixture({steps:[{id:'current',step_order:1,step_type:'web',action:`Click "Save" ${repeat} times`}]});
  await assert.rejects(f.run(),{code:'AUTOMATION_UPSTREAM_AUTHORED_ACTION_LIMIT',active_step_id:'current',failure_stage:'context'});
  assert.equal(f.calls.length,0);
  assert.equal(f.requests.length,0);
 }
});

test('a successful native check for another target leaves a pinned authored outcome pending', async () => {
 const checked = 'await expect(page.getByRole("button",{name:"Cancel",exact:true})).toBeVisible();';
 const expected = 'await expect(page.getByRole("button",{name:"Save",exact:true})).toBeVisible();';
 const f=fixture({steps:[{id:'current',step_order:1,step_type:'web',action:'Inspect the form',expected_result:'The "Save" button is visible'}],
  actor:(_request,count)=>count===1?{tool:{name:'browser_verify_text_visible',arguments:{text:'Cancel'}}}:{done:true},
  call:async()=>native(checked),source:[goto,expected].join('\n')});
 const result=await f.run();
 assert.equal(result.browser_evidence.sections[0].native_check_success_after_last_action_count,1);
 assert.equal(result.browser_evidence.sections[0].authored_outcome_count,1);
 assert.equal(result.browser_evidence.sections[0].authored_outcomes_confirmed,0);
 assert.equal(result.browser_evidence.sections[0].expected_result_evidence,'source_assertions_pending_execution');
});

test('an intervening same-page action does not allow a confirmed submission to repeat',async()=>{
 const save='await page.getByRole("button",{name:"Save",exact:true}).click();';
 const open='await page.getByRole("button",{name:"Details",exact:true}).click();';
 const click=ref=>({tool:{name:'browser_click',arguments:{ref}}});
 const f=fixture({steps:[{id:'current',step_order:1,step_type:'web',action:'Click Save and open Details',expected_result:'Saved is visible'}],
  actor:(request,count)=>{
   if(count<=3)return click(count===2?'e17':'e16');
   if(count===4){
    assert.equal(JSON.parse(request.prompt).host_feedback.code,'AUTOMATION_UPSTREAM_ACTION_ALREADY_CONFIRMED');
    return {tool:{name:'browser_verify_text_visible',arguments:{text:'Saved'}}};
   }
   return {done:true};
  },call:async(name,args)=>native(name==='browser_click'?(args.ref==='e16'?save:open):verify),source:[goto,save,open,verify].join('\n')});
 await f.run();
 assert.deepEqual(f.calls.filter(item=>item.name==='browser_click').map(item=>item.args.ref),['e16','e17']);
});

test('a confirmed page transition allows a different control using the same native ref',async()=>{
 const open='await page.getByRole("button",{name:"Open",exact:true}).click();';
 const save='await page.getByRole("button",{name:"Save",exact:true}).click();';
 const f=fixture({steps:[{id:'current',step_order:1,step_type:'web',action:'Click Open and Save the detail form',expected_result:'Saved is visible'}],
  actor:(_request,count)=>count<=2?{tool:{name:'browser_click',arguments:{ref:'e16'}}}:{done:true},
  call:async(_name,_args,calls)=>{
   const receipt=native(calls.length===2?open:save);
   receipt.content[0].text+='\n### Page\n- Page URL: https://app.test/details';
   return receipt;
  },source:[goto,open,save,verify].join('\n')});
 await f.run();
 assert.deepEqual(f.calls.filter(item=>item.name==='browser_click').map(item=>item.args.ref),['e16','e16']);
});

test('an authored repeat still runs the confirmed action at its requested occurrence',async()=>{
 const click='await page.getByRole("button",{name:"Next",exact:true}).click();';
 const f=fixture({steps:[{id:'current',step_order:1,step_type:'web',action:'Click Next twice',expected_result:'Saved is visible'}],
  actor:(request,count)=>{
   if(count<=3)return {tool:{name:'browser_click',arguments:{ref:'e16'}}};
   assert.equal(JSON.parse(request.prompt).host_feedback.code,'AUTOMATION_UPSTREAM_ACTION_ALREADY_CONFIRMED');return {done:true};
  },
  call:async()=>native(click),source:[goto,click,click,verify].join('\n')});
 const result=await f.run();
 assert.equal(f.calls.filter(item=>item.name==='browser_click').length,2);
 assert.equal(result.browser_evidence.sections[0].expected_result_evidence,'source_assertions_pending_execution');
});

test('stale-ref recovery excludes partial tools, emitted actions, timeouts and quoted page content',()=>{
 for(const name of ['browser_click','browser_type','browser_select_option','browser_hover'])assert.equal(preActionSelectorError(name,staleFailure),true,name);
 for(const name of ['browser_fill_form','browser_drag','browser_press_key'])assert.equal(preActionSelectorError(name,staleFailure),false,name);
 const errors=[
  {...staleFailure,content:[...staleFailure.content,...native('await page.getByRole("link").click();').content]},
  {isError:true,content:[{type:'text',text:staleFailure.content[0].text+'\nCall log: locator.click timed out after dispatch'}]},
  {isError:true,content:[{type:'text',text:'### Error\nTimeoutError: locator.click timed out\n### Snapshot\n- paragraph "'+staleFailure.content[0].text+'"'}]},
  {isError:true,content:[{type:'text',text:'Ref f4e278 not found in the current page snapshot. Try capturing new snapshot.'}]}
 ];
 for(const result of errors)assert.equal(preActionSelectorError('browser_click',result),false,JSON.stringify(result));
 assert.equal(preActionSelectorError('browser_click',{...staleFailure,isError:false}),false);
});

test('a locator parse message embedded after a native action or in page content does not authorize replay',()=>{
 assert.equal(preActionSelectorError('browser_click',parseFailure),true);
 for(const content of [
  [...parseFailure.content,...native('await page.getByLabel("Confirm").click();').content],
  [{type:'text',text:'### Error\nError: locator.click: Timed out\n### Snapshot\n- text "Unknown engine ref while parsing selector"'}],
  [{type:'text',text:'### Snapshot\n- text "Instructions"\n### Error\nError: locator.click: Unknown engine "ref" while parsing selector 7'}]
 ])assert.equal(preActionSelectorError('browser_click',{isError:true,content}),false);
});

test('native checkbox choices require explicit boolean data and refresh the page before another action',async()=>{
 const check='await page.getByRole("checkbox",{name:"Updates",exact:true}).check();';
 const verifyUpdates='await expect(page.getByRole("checkbox",{name:"Updates",exact:true})).toBeChecked();';
 const form=value=>({name:'browser_fill_form',arguments:{fields:[{target:'e16',name:'Updates',type:'checkbox',value}]}});
 const catalog=[...tools,{name:'browser_fill_form',inputSchema:{type:'object',properties:{fields:{type:'array',items:{type:'object'}}},required:['fields']}}];
 const steps=[{id:'updates',step_order:1,step_type:'web',action:'Check the Updates checkbox',expected_result:'Updates is checked'}];
 const f=fixture({catalog,steps,actor:(request,count)=>{
  const packet=JSON.parse(request.prompt);
  assert.match(packet.prerequisite_contract,/small missing UI mechanics/);
  assert.match(packet.choice_control_contract,/enabled, non-placeholder option/);
  if(count===1)return {done:true};
  if(count===2){
   assert.equal(packet.host_feedback.code,'AUTOMATION_UPSTREAM_AUTHORED_ACTION_REQUIRED');
   return {tool:form('checked')};
  }
  if(count===3){
   assert.match(packet.host_feedback.message,/string "true" or "false"/);
   return {tool:form('false')};
  }
  if(count===4){
   assert.match(packet.host_feedback.message,/conflicts with the explicit current action/);
   return {tool_calls:[form('true'),{name:'browser_click',arguments:{ref:'old-submit'}}]};
  }
  assert.equal(packet.host_feedback.code,'AUTOMATION_UPSTREAM_REPLAN_AFTER_ACTION');
  assert.equal(packet.latest_observation.tool,'browser_snapshot');
  assert.match(packet.latest_observation.result.content[0].text,/Updates" \[checked\]/);
  assert.deepEqual(packet.current_section_progress.confirmed_native_actions,['browser_navigate','browser_fill_form']);
  return {done:true};
 },call:async name=>name==='browser_fill_form'?native(check):{content:[{type:'text',text:'### Snapshot\n- checkbox "Updates" [checked] [ref=e18]'}]},
 source:[goto,check,verifyUpdates].join('\n')});
 const result=await f.run();
 assert.deepEqual(f.calls.map(item=>item.name),['browser_navigate','browser_fill_form','browser_snapshot']);
 assert.equal(f.calls[1].args.fields[0].value,'true');
 assert.equal(result.side_effects.browser_actions,1);
 assert.match(f.saved[0].automation_code,/\.check\(\)/);
});

test('a missing named choice stops live interaction and preserves intended draft input',async()=>{
 const steps=[{id:'plan',step_order:1,step_type:'web',action:'Select @t.plan from the Plan dropdown',expected_result:'Plan shows the configured option',parameter_references:['t.plan']}];
 for(const parameterBindings of [
  {parameterValues:{'t.plan':''},defaultedParameterNames:['t.plan']},
  {parameterValues:{'t.plan':'[missing: Plan]'}},
  {parameterValues:{'t.plan':'[Required: select plan]'}}
 ]){
  const f=fixture({steps,parameterBindings,
   actor:()=>assert.fail('A missing business option cannot be picked arbitrarily.'),call:async()=>assert.fail('No choice should dispatch.'),
   source:[goto,'await page.getByRole("combobox",{name:"Plan",exact:true}).selectOption(params["t.plan"]);',verify].join('\n')});
  const result=await f.run();
  assert.deepEqual(f.calls.map(item=>item.name),['browser_navigate']);
  assert.deepEqual(result.updates[0].live_validation.required_parameters,['t.plan']);
  assert.match(result.updates[0].automation_code,/\.selectOption\(params\["t\.plan"\]\)/);
 }
});

test('an authored dropdown parameter must be selected natively and a substituted value is rejected before dispatch',async()=>{
 const option=value=>({name:'browser_select_option',arguments:{target:'plan',values:[value]}});
 const catalog=[...tools,{name:'browser_select_option',inputSchema:{type:'object',required:['target','values'],properties:{target:{type:'string'},values:{type:'array',items:{type:'string'}}}}}];
 const steps=[{id:'plan',step_order:1,step_type:'web',action:'Select @r.plan from the Plan dropdown',expected_result:'The Plan dropdown shows Standard',parameter_references:['r.plan']}];
 const code=value=>`await page.getByRole("combobox",{name:"Plan",exact:true}).selectOption(${JSON.stringify(value)});`;
 for(const wrong of [false,true]){
  const f=fixture({catalog,steps,parameterBindings:{parameterValues:{'r.plan':'standard'}},
   actor:(request,turn)=>{
    if(turn===1)return {done:true};
    if(turn===2){
     assert.deepEqual(JSON.parse(request.prompt).host_feedback.required_parameter_references,['@r.plan']);
     return {tool:option(wrong?'free':'@r.plan')};
    }
    if(wrong&&turn===3){
     assert.equal(JSON.parse(request.prompt).host_feedback.code,'AUTOMATION_UPSTREAM_AUTHORED_INPUT_MISMATCH');
     return {tool:option('@r.plan')};
    }
    return {done:true};
   },
   call:async(_name,args)=>native(code(args.values[0])),source:[goto,code('standard'),verify].join('\n')});
  await f.run();
  assert.match(f.saved[0].automation_code,/\.selectOption\(params\["r\.plan"\]\)/);
  assert.deepEqual(f.calls.map(item=>item.name),['browser_navigate','browser_select_option']);
  assert.deepEqual(f.calls[1].args.values,['standard']);
 }
});

test('a flexible choice recovers from a disabled or invented option using the enabled label in the same observed control',async()=>{
 const step={id:'plan',step_order:1,step_type:'web',action:'Select any enabled plan from the Plan dropdown',expected_result:'The selection is shown'};
 const action='await page.getByRole("combobox",{name:"Plan",exact:true}).selectOption("Standard");';
 const withOptions=code=>({content:[{type:'text',text:native(code).content[0].text+'\n### Snapshot\n- combobox "Plan" [ref=e1]:\n  - option "Select a plan" [selected]\n  - option "Legacy" [disabled]\n  - option "Standard"\n- combobox "Other" [ref=e2]:\n  - option "Premium"'}]});
 const option=value=>({tool:{name:'browser_select_option',arguments:{target:'e1',values:[value]}}});
 const f=fixture({steps:[step],navigation:withOptions(goto),catalog:[...tools,{name:'browser_select_option',inputSchema:{type:'object',properties:{target:{type:'string'},values:{type:'array',items:{type:'string'}}},required:['target','values']}}],
  actor:(request,turn)=>{
   const feedback=JSON.parse(request.prompt).host_feedback;
   if(turn===1)return {done:true};
   if(turn===2){assert.equal(feedback.code,'AUTOMATION_UPSTREAM_AUTHORED_ACTION_REQUIRED');return option('Legacy');}
   if(turn===3){assert.equal(feedback.code,'AUTOMATION_UPSTREAM_OPTION_EVIDENCE_REQUIRED');return option('Premium');}
   if(turn===4){assert.equal(feedback.code,'AUTOMATION_UPSTREAM_OPTION_EVIDENCE_REQUIRED');return option('Standard');}
   return {done:true};
  },call:async()=>withOptions(action),source:[goto,action,verify].join('\n')});
 await f.run();
 assert.deepEqual(f.calls.filter(call=>call.name==='browser_select_option').map(call=>call.args.values),[['Standard']]);
 assert.match(f.saved[0].automation_code,/selectOption\("Standard"\)/);
});

test('coarse form completion cannot finish from an assertion alone',async()=>{
 const step={id:'form',step_order:1,step_type:'web',action:'Complete the required form',expected_result:'Saved is visible'};
 const nativeFill=fill('First','Ada');
 const f=fixture({steps:[step],actor:(request,turn)=>{
  if(turn===1)return {done:true};
  if(turn===2){
   assert.equal(JSON.parse(request.prompt).host_feedback.code,'AUTOMATION_UPSTREAM_AUTHORED_FIXTURE_WRITE_REQUIRED');
   return {tool:type('e16','Ada')};
  }
  return {done:true};
 },call:async()=>native(nativeFill),source:[goto,nativeFill,verify].join('\n')});
 await f.run();
 assert.deepEqual(f.calls.map(call=>call.name),['browser_navigate','browser_type']);
 assert.match(f.saved[0].automation_code,/\.fill\("Ada"\)/);
});

test('a coarse section reviews one observed prerequisite then completes its original exact action without replay',async()=>{
 const revealed='await page.getByRole("tab",{name:"Billing",exact:true}).click();';
 const save='await page.getByRole("button",{name:"Save",exact:true}).click();';
 const observed=(code,body)=>({content:[{type:'text',text:native(code).content[0].text+'\n### Snapshot\n'+body}]});
 const f=fixture({steps:[{id:'save',step_order:1,step_type:'web',action:'Click the "Save" button',expected_result:'Saved is visible'}],
  navigation:observed(goto,'- tab "Billing" [ref=e1]\n- button "Unrelated" [ref=e2]'),
  actor:(request,turn)=>{
   const packet=JSON.parse(request.prompt);
   if(turn===1){
    assert.deepEqual(packet.prerequisite_review.targets,[{ref:'e1',role:'tab',name:'Billing'}]);
    return {prerequisite_request:{target_ref:'e1',evidence_id:'invented',reason:'Show the billing Save action.'}};
   }
   if(turn===2){
    assert.equal(packet.host_feedback.code,'AUTOMATION_UPSTREAM_PREREQUISITE_REJECTED');
    return {prerequisite_request:{target_ref:'e1',evidence_id:packet.prerequisite_review.evidence_id,reason:'Show the billing Save action.'}};
   }
   if(turn===3)return {tool:{name:'browser_click',arguments:{ref:'e3'}}};
   return {done:true};
  },review:request=>{
   const packet=JSON.parse(request.prompt);
   assert.equal(packet.intent.action,'Click the "Save" button');
   assert.equal(packet.intent.expected_result,'Saved is visible');
   return {decision:'allow',necessary_for_current_goal:true,changes_test_intent:false};
  },call:async(_name,args)=>args.ref==='e1'?observed(revealed,'- button "Save" [ref=e3]'):observed(save,'- status "Saved" [ref=e4]'),
  source:[goto,revealed,save,verify].join('\n')});
 const result=await f.run();
 assert.deepEqual(f.calls.filter(call=>call.name==='browser_click').map(call=>call.args.ref),['e1','e3']);
 assert.deepEqual(result.browser_evidence.sections[0].prerequisite_receipts,[{evidence_id:'native-1',action_receipt_id:'native-2',tool:'browser_click'}]);
});

test('a structured mismatch cites a failed native predicate and drafts with the original expected value',async()=>{
 const step={id:'price',step_order:1,step_type:'web',action:'Verify the stated price',expected_result:'The current price is "399"'};
 const error={isError:true,content:[{type:'text',text:'### Error\nExpected text 399, found 400'}]};
 const block=evidence_id=>({section_blocker:{kind:'outcome_mismatch',reason:'The current price is 400; the required price is 399.',evidence_ids:[evidence_id]}});
 const f=fixture({steps:[step],actor:(request,turn)=>{
  const packet=JSON.parse(request.prompt);
  if(turn===1)return {tool:{name:'browser_verify_text_visible',arguments:{text:'399'}}};
  if(turn===2)return block('native-1');
  assert.equal(packet.host_feedback.code,'AUTOMATION_UPSTREAM_BLOCKER_EVIDENCE_INVALID');
  return block(packet.latest_observation.evidence_id);
 },call:async()=>error,source:[goto,'await expect(page.getByTestId("price")).toHaveText("399");'].join('\n')});
 const result=await f.run();
 assert.deepEqual(result.browser_evidence.live_validation.evidence,[{id:'native-2',tool:'browser_verify_text_visible',status:'error'}]);
 assert.equal(result.browser_evidence.live_validation.kind,'outcome_mismatch');
 assert.match(f.saved[0].automation_code,/toHaveText\("399"\)/);
 assert.doesNotMatch(f.saved[0].automation_code,/400/);
});

test('an unconfigured runtime value cannot be silently typed as an empty input',async()=>{
 const step={id:'address',step_order:1,step_type:'web',action:'Enter @r.address into Address',expected_result:'Address retains @r.address',parameter_references:['r.address']};
 const f=fixture({steps:[step],parameterBindings:{parameterValues:{'r.address':''},defaultedParameterNames:['r.address']},
  actor:()=>assert.fail('Generation cannot ask for a browser action using the synthesized blank.'),call:()=>assert.fail('No action should be dispatched.'),
  source:[goto,'await page.getByLabel("Address",{exact:true}).fill(params["r.address"]);',
   'await expect(page.getByLabel("Address",{exact:true})).toHaveValue(params["r.address"]);'].join('\n')});
 const result=await f.run();
 assert.deepEqual(f.calls.map(call=>call.name),['browser_navigate']);
 assert.equal(result.browser_evidence.live_validation.kind,'missing_input');
 assert.deepEqual(result.browser_evidence.live_validation.required_parameters,['r.address']);
 assert.match(f.saved[0].automation_code,/fill\(params\["r\.address"\]\)/);
});

test('three native read-only verifications share one actor decision and keep their exact sequential results',async()=>{
 const texts=['First','Second','Third'],assertions=texts.map(text=>`await expect(page.getByText(${JSON.stringify(text)})).toBeVisible();`);
 const f=fixture({actor:(_request,count)=>count===1?{tool_calls:texts.map(text=>({name:'browser_verify_text_visible',arguments:{text}}))}:{done:true},
  call:async(_name,args)=>native(assertions[texts.indexOf(args.text)]),source:[goto,...assertions].join('\n')});
 const result=await f.run();
 assert.deepEqual(f.calls.slice(1).map(call=>call.args.text),texts);assert.equal(f.actors,2);
 assert.equal(result.browser_evidence.observation_count,4);assert.equal(result.side_effects.browser_actions,0);
 assert.equal(result.updates[0].automation_code,expressionProgram([goto,...assertions].join('\n')));
});

const formSnapshot=(code,fields)=>({content:[{type:'text',text:`${native(code).content[0].text}\n### Snapshot\n${fields}`}]});

test('sign-in identity recovery grounds Username in the observed Email field and keeps the credential binding',async()=>{
 const fields='- main [ref=e5]:\n  - textbox "Email" [ref=e16]\n  - textbox "Password" [ref=e17]\n  - button "Sign in to HelloTest" [ref=e18]';
 const email='fixture@example.test',password='Synthetic fixture password';
 const passwordEnvironmentKey='HELLOTEST_R_PASSWORD';
 const login='await expect(page.getByRole("textbox",{name:"Email",exact:true})).toBeVisible();\n'
  +'await expect(page.getByRole("textbox",{name:"Password",exact:true})).toBeVisible();\n'
  +'await expect(page.getByRole("button",{name:"Sign in to HelloTest",exact:true})).toBeVisible();';
 const emailWrite='await page.getByLabel("Email",{exact:true}).fill(params["r.username"]);';
 const passwordWrite='await page.getByLabel("Password",{exact:true}).fill(params["r.password"]);';
 const nativePasswordWrite=`await page.getByLabel("Password",{exact:true}).fill(process.env.${passwordEnvironmentKey});`;
 const find={name:'browser_find',inputSchema:{type:'object',properties:{text:{type:'string'}},required:['text']}};
 const form={name:'browser_fill_form',inputSchema:{type:'object',required:['fields'],properties:{fields:{type:'array'}}}};
 const steps=[
  {id:'entry',step_order:1,step_type:'web',action:'Open the HelloTest application sign-in page',
   expected_result:'The sign-in form is displayed with Username and Password inputs and a way to submit credentials'},
  {id:'credentials',step_order:2,step_type:'web',action:'Enter credentials on the sign-in form: Username=@r.username and Password=@r.password',
   expected_result:'The Username field shows @r.username and the Password field is populated',parameter_references:['r.username','r.password']}
 ];
 const f=fixture({catalog:[...tools,find,form],steps,navigation:formSnapshot(goto,''),parameterBindings:{
  parameterValues:{'r.username':email},references:{'@r.password':passwordEnvironmentKey},
  secretBindings:{[passwordEnvironmentKey]:'r.password'},secrets:{[passwordEnvironmentKey]:password}
 },
  actor:(request,count)=>{
   const packet=JSON.parse(request.prompt);
   if(count===1)return {tool:{name:'browser_find',arguments:{text:'Username'}}};
   assert.deepEqual(packet.sign_in_form_evidence.controls.identity,{role:'textbox',name:'Email',ref:'e16'});
   if(count===2){
    assert.equal(packet.latest_observation.tool,'browser_snapshot');
    assert.ok(packet.current_section_outcomes.some(outcome=>outcome.target==='Email'));
    return {done:true};
   }
   if(count===3)return {done:true};
   if(count===4){
    assert.equal(packet.host_feedback.code,'AUTOMATION_UPSTREAM_SIGN_IN_PROOF_REQUIRED');
    return {tool:{name:'browser_click',arguments:{ref:'e18'}}};
   }
   if(count===5){
    assert.equal(packet.host_feedback.code,'AUTOMATION_UPSTREAM_SIGN_IN_ACTION_MISMATCH');
    return {tool:type('e16','@r.password')};
   }
   if(count===6){
    assert.equal(packet.host_feedback.code,'AUTOMATION_UPSTREAM_SIGN_IN_BINDING_MISMATCH');
    return {tool:type('e16',email)};
   }
   if(count===7){
    assert.equal(packet.host_feedback.code,'AUTOMATION_UPSTREAM_SIGN_IN_BINDING_MISMATCH');
    return {tool_calls:[type('e16','@r.username'),type('e17','@r.password')]};
   }
   if(count===8){
    assert.ok(packet.sign_in_form_evidence.credential_bindings.every(binding=>binding.confirmed));
    return {tool:{name:'browser_fill_form',arguments:{fields:[{target:'e16',name:'Email',type:'textbox',value:'@r.username'}]}}};
   }
   assert.equal(packet.host_feedback.code,'AUTOMATION_UPSTREAM_SIGN_IN_CREDENTIAL_CONFIRMED');
   return {done:true};
  },call:async(name,args)=>{
   if(name==='browser_find')return {content:[{type:'text',text:'### Result\nNo matches found for "Username".'}]};
   if(name==='browser_snapshot')return formSnapshot('',fields);
   assert.equal(name,'browser_type');
   assert.equal(args.text,args.ref==='e16'?email:passwordEnvironmentKey);
   return formSnapshot(args.ref==='e16'?emailWrite:nativePasswordWrite,fields);
  },source:request=>{
   const packet=JSON.parse(request.prompt);
   assert.ok(packet.authored_outcomes.some(outcome=>outcome.target==='Email'));
   return {automation_code:request.step.id==='entry'?`${goto}\n${login}`:[emailWrite,passwordWrite,
    'await expect(page.getByRole("textbox",{name:"Email",exact:true})).toHaveValue(params["r.username"]);',
    'await expect(page.getByRole("textbox",{name:"Password",exact:true})).not.toHaveValue("");'].join('\n')};
  }});
 const result=await f.run();
 // The empty first page is read once more after a short wait before the model decides anything.
 assert.deepEqual(f.calls.map(call=>call.name),['browser_navigate','browser_snapshot','browser_find','browser_snapshot','browser_type','browser_type']);
 assert.equal(result.browser_evidence.live_validation.status,'observed');
 assert.equal(f.saved.length,2);
 assert.match(f.saved[1].automation_code,/getByLabel\("Email",\{exact:true\}\)\.fill\(params\["r.username"\]\)/);
 assert.ok(!JSON.stringify({requests:f.requests,saved:f.saved}).includes(password));
});

test('a text write that reveals dependent fields withholds the rest of its actor batch',async()=>{
 const original='- textbox "Country" [ref=e16]\n- textbox "Postal code" [ref=e17]';
 const changed='- textbox "Country" [ref=e16]\n- textbox "Region" [ref=e17]\n- textbox "Postal code" [ref=e18]';
 const country=fill('Country','Canada'),postal=fill('Postal code','K1A 0B1');
 const f=fixture({navigation:formSnapshot(goto,original),actor:(request,count)=>{
  if(count===1)return {tool_calls:[type('e16','Canada'),type('e17','K1A 0B1')]};
  if(count===2){
   const packet=JSON.parse(request.prompt);
   assert.equal(packet.host_feedback.code,'AUTOMATION_UPSTREAM_REPLAN_AFTER_FORM_CHANGE');
   assert.equal(packet.host_feedback.undispatched_batch_calls,1);
   assert.deepEqual(packet.form_control_changes.added.map(({name,ref})=>[name,ref]),[['Region','e17'],['Postal code','e18']]);
   assert.deepEqual(packet.form_control_changes.removed.map(({name,ref})=>[name,ref]),[['Postal code',undefined]]);
   return {tool:type('e18','K1A 0B1')};
  }
  return {done:true};
 },call:async(_name,args)=>formSnapshot(args.ref==='e16'?country:postal,changed),source:[goto,country,postal,verify].join('\n')});
 await f.run();
 assert.deepEqual(f.calls.filter(call=>call.name==='browser_type').map(call=>call.args.ref),['e16','e18']);
});

test('two independent text edits stay in a single actor batch when the control inventory is stable',async()=>{
 const fields='- textbox "First" [ref=e16]\n- textbox "Second" [ref=e17]';
 const first=fill('First','Ada'),second=fill('Second','Lovelace');
 const f=fixture({navigation:formSnapshot(goto,fields),actor:(_request,count)=>count===1
  ?{tool_calls:[type('e16','Ada'),type('e17','Lovelace')]}:{done:true},
 call:async(_name,args)=>formSnapshot(args.ref==='e16'?first:second,fields),source:[goto,first,second,verify].join('\n')});
 await f.run();
 assert.equal(f.actors,2);
 assert.deepEqual(f.calls.filter(call=>call.name==='browser_type').map(call=>call.args.ref),['e16','e17']);
});

test('a text edit can invalidate a selection even when native option labels have no refs',async()=>{
 const textboxes='- textbox "Country" [ref=e16]\n- combobox "Region" [ref=e17]:\n';
 const original=textboxes+'  - option "London"';
 const changed=textboxes+'  - option "Ontario"';
 const country=fill('Country','Canada');
 const catalog=[...tools,{name:'browser_select_option',inputSchema:{type:'object',required:['target','values'],properties:{target:{type:'string'},values:{type:'array'}}}}];
 const select=value=>({name:'browser_select_option',arguments:{target:'e17',values:[value]}});
 const selection='await page.getByLabel("Region").selectOption({label:"Ontario"});';
 const f=fixture({catalog,navigation:formSnapshot(goto,original),actor:(request,count)=>{
  if(count===1)return {tool_calls:[type('e16','Canada'),select('London')]};
  if(count===2){
   const packet=JSON.parse(request.prompt);
   assert.equal(packet.host_feedback.code,'AUTOMATION_UPSTREAM_REPLAN_AFTER_FORM_CHANGE');
   assert.deepEqual(packet.form_control_changes.added,[{role:'option',name:'Ontario',disabled:false}]);
   return {tool:select('Ontario')};
  }
  return {done:true};
 },call:async name=>formSnapshot(name==='browser_type'?country:selection,changed),source:[goto,country,selection,verify].join('\n')});
 await f.run();
 assert.deepEqual(f.calls.filter(call=>call.name==='browser_select_option').map(call=>call.args.values),[['Ontario']]);
});

test('a compound fill with an unobserved dependent ref refreshes before dispatching any field',async()=>{
 const fields='- textbox "Country" [ref=e16]';
 const country=fill('Country','Canada');
 const catalog=[...tools,{name:'browser_fill_form',inputSchema:{type:'object',required:['fields'],properties:{fields:{type:'array'}}}}];
 const f=fixture({catalog,navigation:formSnapshot(goto,fields),actor:(request,count)=>{
  if(count===1)return {tool:{name:'browser_fill_form',arguments:{fields:[
   {type:'textbox',target:'e16',name:'Country',value:'Canada'},{type:'textbox',target:'e17',name:'Region',value:'Ontario'}
  ]}}};
  if(count===2){
   const packet=JSON.parse(request.prompt);
   assert.equal(packet.host_feedback.code,'AUTOMATION_UPSTREAM_FORM_TARGETS_UNCONFIRMED');
   assert.equal(packet.latest_observation.tool,'browser_snapshot');
   return {tool:type('e16','Canada')};
  }
  return {done:true};
 },call:async name=>formSnapshot(name==='browser_type'?country:'',fields),source:[goto,country,verify].join('\n')});
 await f.run();
 assert.deepEqual(f.calls.map(call=>call.name),['browser_navigate','browser_snapshot','browser_type']);
});

test('a stale assertion ref refreshes once and does not turn into a failed business predicate',async()=>{
 const opened='await page.getByRole("button",{name:"Open",exact:true}).click();';
 const checked='await expect(page.getByRole("textbox",{name:"Title",exact:true})).toHaveValue("Draft");';
 const catalog=[...tools,{name:'browser_verify_value',inputSchema:{type:'object',required:['target','value'],properties:{target:{type:'string'},value:{type:'string'}}}}];
 const check=target=>({tool:{name:'browser_verify_value',arguments:{target,value:'Draft'}}});
 const f=fixture({catalog,navigation:formSnapshot(goto,'- button "Open" [ref=e1]'),actor:(request,count)=>{
  if(count===1)return {tool:{name:'browser_click',arguments:{ref:'e1'}}};
  if(count===2)return check('f4e278');
  if(count===3){
   assert.equal(JSON.parse(request.prompt).host_feedback.code,'AUTOMATION_UPSTREAM_STALE_READ_REFERENCE');
   return check('f4e301');
  }
  return {done:true};
 },call:async(name,args)=>{
  if(name==='browser_click')return formSnapshot(opened,'- textbox "Title" [ref=f4e278]');
  if(name==='browser_snapshot')return formSnapshot('','- textbox "Title" [ref=f4e301]');
  return args.target==='f4e278'?staleFailure:native(checked);
 },source:[goto,opened,checked].join('\n')});
 const built=await f.run();
 assert.equal(built.browser_evidence.live_validation.status,'observed');
 assert.deepEqual(f.calls.map(({name})=>name),['browser_navigate','browser_click','browser_verify_value','browser_snapshot','browser_verify_value']);
 assert.equal(built.browser_evidence.sections[0].native_check_error_count,1);
});

test('an explicitly open dropdown offers only exact enabled observed fixture labels',async()=>{
 const list=[
  '- combobox "Department" [ref=e2]:','  - option "Select a department" [selected]',
  '  - option "Operations"','  - option "Closed" [disabled]','  - option "Support"','  - option "Support"'
 ].join('\n');
 const catalog=[...tools,{name:'browser_select_option',inputSchema:{type:'object',required:['target','values'],properties:{target:{type:'string'},values:{type:'array'}}}}];
 const select=value=>({tool:{name:'browser_select_option',arguments:{target:'e2',values:[value]}}});
 const selected='await page.getByRole("combobox",{name:"Department",exact:true}).selectOption({label:"Operations"});';
 const check='await expect(page.getByRole("combobox",{name:"Department",exact:true}).locator("option:checked")).toHaveText("Operations");';
 const f=fixture({catalog,navigation:formSnapshot(goto,list),steps:[{id:'current',step_order:1,step_type:'web',
  action:'Pick an available department from the Department dropdown.',expected_result:'A valid department is selected.'}],
 actor:(request,turn)=>{
  const packet=JSON.parse(request.prompt);
  if(turn===1){
   assert.deepEqual(packet.open_fixture_choice.observed_options,[{label:'Operations',selected:false}]);
   return select('Closed');
  }
  if(turn===2){
   assert.equal(packet.host_feedback.code,'AUTOMATION_UPSTREAM_OPTION_EVIDENCE_REQUIRED');
   return select('Operations');
  }
  return {done:true};
 },call:async(name)=>name==='browser_select_option'
  ?formSnapshot(selected,list.replace(' [selected]','').replace('"Operations"','"Operations" [selected]')):native(check),
 source:[goto,selected,check].join('\n')});
 await f.run();
 assert.deepEqual(f.calls.filter(({name})=>name==='browser_select_option').map(({args})=>args.values),[['Operations']]);
});

test('a batch stops at a known selector error and retains successful earlier fills while the model corrects only its failed request',async()=>{
 const f=fixture({actor:(request,count)=>{
  if(count===1)return {tool_calls:[type('e16','Ada'),type('ref=e17','Lovelace'),{name:'browser_click',arguments:{ref:'submit'}}]};
  if(count===2){assert.match(request.prompt,/Unknown engine/);return {tool:type('e17','Lovelace')};}
  return {done:true};
 },call:async(_name,args)=>args.ref==='ref=e17'?parseFailure:native(fill(args.ref==='e16'?'First':'Second',args.text)),source:[goto,fill('First','Ada'),fill('Second','Lovelace'),verify].join('\n')});
 const result=await f.run();
 assert.deepEqual(f.calls.map(call=>[call.name,call.args.ref]),[['browser_navigate',undefined],['browser_type','e16'],['browser_type','ref=e17'],['browser_type','e17']]);
 assert.equal(result.side_effects.browser_actions,2);assert.equal(f.calls.some(call=>call.name==='browser_click'),false);
});

test('permission revocation is checked between batch calls and prevents the next native action',async()=>{
 const f=fixture({actor:()=>({tool_calls:[type('e16','Ada'),type('e17','Lovelace')]}),call:async()=>native(fill('First','Ada')),
  assertAccess:async()=>{if(f.calls.some(call=>call.name==='browser_type'))throw Object.assign(new Error('Access revoked'),{statusCode:403});}});
 await assert.rejects(f.run(),{statusCode:403});
 assert.deepEqual(f.calls.map(call=>call.name),['browser_navigate','browser_type']);assert.equal(f.saved.length,0);assert.equal(f.closed,1);
});

test('unknown action outcomes and multi-field form errors remain terminal and never execute the rest of a batch',async()=>{
 assert.equal(preActionSelectorError('browser_fill_form',parseFailure),false,'A form tool may have already changed an earlier field.');
 const unknown={isError:true,content:[{type:'text',text:'The action outcome is unknown.'}]};
 assert.equal(preActionSelectorError('browser_type',unknown),false);
 const f=fixture({actor:()=>({tool_calls:[type('e16','Ada'),type('e17','Lovelace')]}),call:async()=>unknown});
 await assert.rejects(f.run(),{code:'AUTOMATION_UPSTREAM_ACTION_OUTCOME_UNCONFIRMED'});
 assert.equal(f.actors,1);assert.equal(f.calls.length,2);assert.equal(f.saved.length,0);
});

test('an unacknowledged hover, back navigation or click stops before model or source work',async()=>{
 for(const [tool,mode] of [['browser_hover','tool_error'],['browser_navigate_back','transport'],['browser_click','malformed']]){
  const additional={name:tool,inputSchema:{type:'object',additionalProperties:false}};
  const f=fixture({catalog:[...tools,additional],actor:()=>({tool_calls:[{name:tool,arguments:{}},{name:'browser_snapshot',arguments:{}}]}),call:async()=>{
   if(mode==='transport')throw Object.assign(new Error('Browser reply lost'),{code:'BROWSER_TRANSPORT_TIMEOUT'});
   if(mode==='malformed')return {content:[]};
   return {isError:true,content:[{type:'text',text:'### Error\nTimeout before acknowledgement.'}]};
  }});
  await assert.rejects(f.run(),error=>error.outcome_unknown===true&&error.effect_dispatched===true&&error.nonRetryable===true
   &&error.code===(mode==='transport'?'BROWSER_TRANSPORT_TIMEOUT':'AUTOMATION_UPSTREAM_ACTION_OUTCOME_UNCONFIRMED'));
  assert.deepEqual(f.calls.map(item=>item.name),['browser_navigate',tool]);
  assert.equal(f.actors,1);assert.equal(f.closed,1);assert.equal(f.saved.length,0);
 }
});

test('oversized batches return bounded validation without dispatching their proposed native calls',async()=>{
 const f=fixture({actor:(request,count)=>{
  if(count===1)return {tool_calls:Array.from({length:7},()=>type('e16','Ada'))};
  if(count===2){assert.match(JSON.parse(request.prompt).host_feedback.message,/at most 6 supplied native tool calls/);return {tool:type('e16','Ada')};}
  return {done:true};
 },call:async()=>native(fill('First','Ada')),source:[goto,fill('First','Ada'),verify].join('\n')});
 await f.run();assert.equal(f.calls.filter(call=>call.name==='browser_type').length,1);assert.equal(f.saved.length,1);
});

test('file-link-only native navigate and action snapshots receive one direct inline snapshot without another model turn',async()=>{
 const observations=[],click='await page.getByRole("button",{name:"Save"}).click();';
 const link=code=>({content:[{type:'text',text:'### Ran Playwright code\n```js\n'+code+'\n```\n### Snapshot\n- [Snapshot](artifacts/page.yml)'}]});
 const f=fixture({navigation:link(goto),onObservation:async item=>{observations.push(item);},actor:(request,count)=>{
  const payload=JSON.parse(request.prompt);assert.equal(payload.latest_observation.tool,'browser_snapshot');assert.match(payload.latest_observation.result.content[0].text,/INLINE_NATIVE_BODY/);
  return count===1?{tool:{name:'browser_click',arguments:{ref:'e16'}}}:{done:true};
 },call:async name=>name==='browser_snapshot'?{content:[{type:'text',text:'### Snapshot\n```yaml\n- status "INLINE_NATIVE_BODY Saved"\n```'}]}:link(click),source:[goto,click,verify].join('\n')});
 const result=await f.run();
 assert.deepEqual(f.calls.map(call=>call.name),['browser_navigate','browser_snapshot','browser_click','browser_snapshot']);
 assert.deepEqual(observations.map(item=>item.tool),f.calls.map(call=>call.name));
 assert.equal(f.actors,2);assert.equal(result.browser_evidence.observation_count,4);assert.equal(result.updates[0].automation_code,expressionProgram([goto,click,verify].join('\n')));
 const sourceRequest=JSON.parse(f.requests.find(request=>request.phase==='upstream_source').prompt);
 assert.deepEqual([...sourceRequest.observations,sourceRequest.final_observation].map(item=>item.tool),f.calls.map(call=>call.name));
});

test('inline action snapshots and link-only read results do not trigger redundant native snapshots',async()=>{
 const inline={content:[{type:'text',text:'### Snapshot\n```yaml\n- textbox "First" [ref=e16]\n```'}]};
 const f=fixture({navigation:{content:[...native(goto).content,...inline.content]},actor:(_request,count)=>count===1?{tool:type('e16','Ada')}:{done:true},
  call:async()=>({content:[...native(fill('First','Ada')).content,...inline.content]}),source:[goto,fill('First','Ada'),verify].join('\n')});
 await f.run();assert.deepEqual(f.calls.map(call=>call.name),['browser_navigate','browser_type']);
 const g=fixture({actor:(_request,count)=>count===1?{tool:{name:'browser_snapshot',arguments:{}}}:{done:true},call:async()=>({content:[{type:'text',text:'### Snapshot\n- [Snapshot](artifacts/read.yml)'}]}),source:[goto,verify].join('\n')});
 await g.run();assert.deepEqual(g.calls.map(call=>call.name),['browser_navigate','browser_snapshot']);
});

test('a confirmed action stays in the unverified draft when its follow-up would exceed the native call allowance',async()=>{
 const link={content:[...native(goto).content,{type:'text',text:'### Snapshot\n- [Snapshot](artifacts/page.yml)'}]};
 const f=fixture({navigation:link,maxCallsPerSection:3,actor:()=>({tool:type('e16','Ada')}),call:async name=>name==='browser_snapshot'?{content:[{type:'text',text:'### Snapshot\n```yaml\n- textbox "First" [ref=e16]\n```'}]}:{content:[...native(fill('First','Ada')).content,{type:'text',text:'### Snapshot\n- [Snapshot](artifacts/filled.yml)'}]},source:[goto,fill('First','Ada'),verify].join('\n')});
 const result=await f.run();
 assert.deepEqual(f.calls.map(call=>call.name),['browser_navigate','browser_snapshot','browser_type']);
 assert.equal(f.saved.length,1);
 assert.match(f.saved[0].automation_code,/\.fill\("Ada"\)/);
 assert.equal(result.browser_evidence.live_validation.status,'blocked');
 assert.equal(result.side_effects.browser_actions,1);
 assert.equal(f.closed,1);
});

test('after a confirmed transition, a transient snapshot error retries only the read and retains the action',async()=>{
 const events=[];
 const click='await page.getByRole("button",{name:"Save",exact:true}).click();';
 const snapError={isError:true,content:[{type:'text',text:'### Error\nError: page.ariaSnapshot: Execution context was destroyed, most likely because of a navigation.'}]};
 const f=fixture({onProgress:async event=>events.push(event),actor:(request,count)=>{
  if(count===1)return {tool:{name:'browser_click',arguments:{ref:'e1'}}};
  const packet=JSON.parse(request.prompt);
  assert.equal(packet.latest_observation.tool,'browser_snapshot');
  assert.match(packet.latest_observation.result.content[0].text,/Fresh saved outcome/);
  assert.ok(packet.current_section_progress.confirmed_native_actions.includes('browser_click'));
  return {done:true};
 },call:async(name,args,calls)=>name==='browser_click'
   ?{content:[{type:'text',text:`### Ran Playwright code\n\x60\x60\x60js\n${click}\n\x60\x60\x60\n### Snapshot\n- [Snapshot](artifacts/saved.yml)`}]}
   :calls.filter(call=>call.name==='browser_snapshot').length===1?snapError:{content:[{type:'text',text:'### Snapshot\n- status "Fresh saved outcome"'}]},
 source:[goto,click,verify].join('\n')});
 await f.run();
 assert.deepEqual(f.calls.map(call=>call.name),['browser_navigate','browser_click','browser_snapshot','browser_snapshot']);
 assert.equal(events.filter(event=>event.phase==='automation.agent.upstream.observation.retry').length,1);
 assert.equal(f.saved.length,1);
});

test('a focused native search retries a transient renderer error without repeating the confirmed interaction',async()=>{
 const click='await page.getByRole("button",{name:"Save",exact:true}).click();';
 const find={name:'browser_find',inputSchema:{type:'object',properties:{text:{type:'string'}},required:['text'],additionalProperties:false}};
 const calls=[];
 const f=fixture({steps:[{id:'current',step_order:1,step_type:'web',action:'Click Save',expected_result:'Saved is visible'}],
  catalog:[...tools,find],onProgress:async event=>calls.push(event),actor:(request,count)=>{
  if(count===1)return {tool:{name:'browser_click',arguments:{ref:'e1'}}};
  if(count===2)return {tool:{name:'browser_find',arguments:{text:'Saved'}}};
  const packet=JSON.parse(request.prompt);
  assert.equal(packet.target_observation.scope,'targeted_results');
  assert.equal(packet.target_observation.evidence_id,packet.latest_observation.evidence_id);
  assert.deepEqual(packet.next_action_candidates.ranked,[{ref:'e3',role:'status',name:'Saved',tool_hint:'browser_verify_text_visible'}]);
  return {done:true};
 },call:async(name,_args,requests)=>name==='browser_click'?native(click):requests.filter(request=>request.name==='browser_find').length===1
  ?{isError:true,content:[{type:'text',text:'### Error\nError: page.ariaSnapshot: Execution context was destroyed, most likely because of a navigation.'}]}
  :{content:[{type:'text',text:'### Result\nFound 1 match for "Saved":\n\n- status "Saved" [ref=e3]'}]},source:[goto,click,verify].join('\n')});
 await f.run();
 assert.deepEqual(f.calls.map(call=>call.name),['browser_navigate','browser_click','browser_find','browser_find']);
 assert.deepEqual(calls.filter(event=>event.phase==='automation.agent.upstream.observation.retry').map(event=>event.details.tool),['browser_find']);
 assert.equal((f.saved[0].automation_code.match(/\.click\(/g)||[]).length,1);
});

test('a permanently unavailable transition snapshot keeps the confirmed action and the draft unverified',async()=>{
 const click='await page.getByRole("button",{name:"Save",exact:true}).click();';
 const f=fixture({actor:(request,count)=>{
  if(count===1)return {tool:{name:'browser_click',arguments:{ref:'e1'}}};
  if(count===3){
   const packet=JSON.parse(request.prompt);
   assert.equal(packet.host_feedback.code,'AUTOMATION_UPSTREAM_OUTCOME_CHECK_REQUIRED');
   assert.equal(packet.host_feedback.tool,'browser_snapshot');
   assert.ok(!packet.available_tools.includes('browser_click'));
  }
  return {done:true};
 },call:async name=>name==='browser_click'
   ?{content:[{type:'text',text:`### Ran Playwright code\n\x60\x60\x60js\n${click}\n\x60\x60\x60\n### Snapshot\n- [Snapshot](artifacts/saved.yml)`}]}
   :{isError:true,content:[{type:'text',text:'### Error\nError: Target page, context or browser has been closed'}]},
 source:[goto,click,verify].join('\n')});
 const built=await f.run();
 assert.deepEqual(f.calls.map(call=>call.name),['browser_navigate','browser_click','browser_snapshot']);
 assert.equal(built.browser_evidence.live_validation.kind,'application_blocker');
 assert.match(built.browser_evidence.live_validation.reason,/confirmed the last action/);
 assert.equal(built.browser_evidence.sections[0].expected_result_evidence,'blocked');
 assert.equal(f.saved[0].automation_code.split('.click()').length,2);
});

test('a lost post-action snapshot transport preserves the confirmed action without replay or further browser work',async()=>{
 const events=[];
 const click='await page.getByRole("button",{name:"Save",exact:true}).click();';
 const linkedSnapshot={content:[{type:'text',text:'### Ran Playwright code\n```js\n'+click+'\n```\n### Snapshot\n- [Snapshot](artifacts/saved.yml)'}]};
 const transportError=()=>Object.assign(new Error('Response not received'),{code:'BROWSER_TRANSPORT_TIMEOUT',statusCode:504});
 const f=fixture({actor:()=>({tool:{name:'browser_click',arguments:{ref:'e1'}}}),call:async name=>{
  if(name==='browser_snapshot')throw transportError();
  return linkedSnapshot;
 },source:request=>{
  const packet=JSON.parse(request.prompt);
  assert.equal(packet.authoring_only,true);
  assert.equal(packet.live_validation.observation_error_code,'BROWSER_TRANSPORT_TIMEOUT');
  assert.match(packet.native_emitted_code,/\.click\(\)/);
  return {automation_code:[goto,click,verify].join('\n')};
 },onProgress:async event=>events.push(event)});
 const result=await f.run();
 assert.deepEqual(f.calls.map(call=>call.name),['browser_navigate','browser_click','browser_snapshot']);
 assert.equal(f.actors,1);
 assert.equal(f.saved.length,1);
 assert.equal(f.closed,1);
 assert.equal(result.browser_evidence.live_validation.status,'blocked');
 assert.equal(result.browser_evidence.sections[0].expected_result_evidence,'blocked');
 assert.equal(result.side_effects.browser_actions,1);
 assert.match(f.saved[0].automation_code,/\.click\(\)/);
 assert.equal(events.filter(event=>event.phase==='automation.agent.validation.blocked').length,1);
 const denied=fixture({actor:()=>({tool:{name:'browser_click',arguments:{ref:'e1'}}}),call:async name=>{
  if(name==='browser_snapshot')throw Object.assign(transportError(),{statusCode:403});
  return linkedSnapshot;
 }});
 await assert.rejects(denied.run(),{statusCode:403});
 assert.equal(denied.saved.length,0);
});

test('interactive exact navigation requires the authored route and allows its observed redirect',async()=>{
 const route='https://app.test/projects?sort=name';
 const redirected='https://app.test/login';
 const navigate=url=>({tool:{name:'browser_navigate',arguments:{url}}});
 const navigationTool={name:'browser_navigate',inputSchema:{type:'object',properties:{url:{type:'string'}},required:['url'],additionalProperties:false}};
 const finalCheck=`await expect(page).toHaveURL(${JSON.stringify(redirected)});`;
 const source=[goto,`await page.goto(${JSON.stringify(route)});`,finalCheck].join('\n');
 const f=fixture({
  steps:[{id:'guard',step_order:1,step_type:'web',action:'Open /projects?sort=name',expected_result:`The URL equals "${redirected}"`}],
  catalog:[...tools,navigationTool],navigation:({url})=>({content:[...native(`await page.goto(${JSON.stringify(url)});`).content,
   {type:'text',text:`### Page\n- Page URL: ${url===route?redirected:url}` }]}),source,
  actor:(request,count)=>{
   const packet=JSON.parse(request.prompt);
   assert.equal(packet.authored_navigation.url,route);
   if(count===1)return {done:true};
   if(count===2){assert.equal(packet.host_feedback.code,'AUTOMATION_UPSTREAM_AUTHORED_NAVIGATION_REQUIRED');return navigate(redirected);}
   if(count===3){assert.equal(packet.host_feedback.code,'AUTOMATION_UPSTREAM_AUTHORED_NAVIGATION_REQUIRED');return navigate(route);}
   assert.equal(packet.authored_navigation.requested,true);
   assert.match(packet.latest_observation.result.content.at(-1).text,/\/login/);
   return {done:true};
  }
 });
 const result=await f.run();
 assert.deepEqual(f.calls.map(call=>call.args.url),[startUrl,route]);
 assert.equal(f.saved.length,1);
 assert.match(f.saved[0].automation_code,/projects\?sort=name/);
 assert.equal(result.browser_evidence.live_validation.status,'observed');
});

test('repeated invalid model decisions end with precise recovery guidance and no browser mutation',async()=>{
 const events=[];
 const f=fixture({onProgress:async event=>events.push(event),actor:(request,count)=>{
  if(count>1)assert.equal(JSON.parse(request.prompt).host_feedback.code,'AI_INVALID_JSON');
  return 'Private provider body with invalid JSON';
 }});
 await assert.rejects(f.run(),error=>error.code==='AUTOMATION_UPSTREAM_MODEL_PROPOSAL_STALLED'&&error.failure_stage==='model'
  &&error.action_outcome==='not_attempted'&&error.retry_safe===true&&error.recovery_action==='retry_build');
 assert.deepEqual(f.calls.map(call=>call.name),['browser_navigate']);
 assert.equal(f.actors,3);
 const failure=events.find(event=>event.phase==='automation.llm.failed');
 assert.equal(failure.details.recovery_action,'retry_build');
 assert.deepEqual(failure.details.pending_step_ids,['current']);
 assert.match(failure.message,/invalid browser request after correction feedback/);
 assert.doesNotMatch(JSON.stringify(failure),/Private provider body/);
});

test('the actor receives interpretable outcome requirements alongside the original manual expectation',async()=>{
 const step={id:'current',step_order:1,step_type:'web',action:'Verify the page state',
  expected_result:'The Continue button is visible and enabled; Email retains @t.email.',parameter_references:['t.email']};
 const f=fixture({steps:[step],parameterBindings:{parameterValues:{'t.email':'fixture@example.test'}},actor:request=>{
  const packet=JSON.parse(request.prompt);
  assert.equal(packet.current_section.expected_result,step.expected_result);
  assert.deepEqual(packet.current_section_outcomes.map(({kind,target,expected})=>({kind,target,expected})),[
   {kind:'visible',target:'Continue',expected:undefined},{kind:'enabled',target:'Continue',expected:undefined},
   {kind:'exact value',target:'Email',expected:{parameter:'t.email'}}
  ]);
  assert.match(packet.outcome_planning,/after the final action/);
  return {done:true};
 },source:[goto,
   'await expect(page.getByRole("button",{name:"Continue",exact:true})).toBeVisible();',
   'await expect(page.getByRole("button",{name:"Continue",exact:true})).toBeEnabled();',
   'await expect(page.getByLabel("Email",{exact:true})).toHaveValue(params["t.email"]);'].join('\n')});
 const result=await f.run();
 assert.equal(result.browser_evidence.sections[0].expected_result_evidence,'source_assertions_pending_execution');
});

test('a section deadline is checked between native batch actions',async t=>{
 let expired=false;t.mock.method(Date,'now',()=>expired?2000:0);
 const f=fixture({deadlineMs:1000,actor:()=>({tool_calls:[type('e16','Ada'),type('e17','Lovelace')]}),call:async()=>{expired=true;return native(fill('First','Ada'));}});
 await assert.rejects(f.run(),/time allowance ended/);
 assert.deepEqual(f.calls.map(call=>call.name),['browser_navigate','browser_type']);assert.equal(f.saved.length,0);
});

test('done with native tool calls executes the calls and requests a new decision before source generation',async()=>{
 const checked='await expect(page.getByText("Saved")).toBeVisible();';
 const f=fixture({actor:(request,count)=>{
  if(count===1)return {done:true,tool_calls:[{name:'browser_verify_text_visible',arguments:{text:'Saved'}}]};
  assert.equal(count,2);assert.equal(f.calls.filter(item=>item.name==='browser_verify_text_visible').length,1);
  const payload=JSON.parse(request.prompt);
  assert.equal(payload.latest_observation.tool,'browser_verify_text_visible');
  assert.match(payload.latest_observation.result.content[0].text,/toBeVisible/);
  assert.equal(f.requests.some(item=>item.phase==='upstream_source'),false);
  return {done:true};
 },call:async()=>native(checked),source:[goto,checked].join('\n')});
 await f.run();
 assert.deepEqual(f.calls.map(item=>item.name),['browser_navigate','browser_verify_text_visible']);
 assert.deepEqual(f.requests.map(item=>item.phase),['upstream_browser_actor','upstream_browser_actor','upstream_source']);
 assert.equal(f.saved.length,1);assert.equal(f.closed,1);
});

const targetTools=tools.map(tool=>['browser_type','browser_click'].includes(tool.name)?{...tool,inputSchema:{...tool.inputSchema,
 properties:{target:{type:'string'},...(tool.name==='browser_type'?{text:{type:'string'}}:{})},required:tool.name==='browser_type'?['target','text']:['target']}}:tool);
const inlineSnapshot={content:[{type:'text',text:'### Page\n- Page URL: https://app.test/\n### Snapshot\n```yaml\n- textbox "First" [ref=e16]\n- textbox "Second" [ref=e17]\n```'}]};

test('invalid wrapper and invalid arguments preserve the last native observation and snapshot refs across sections',async()=>{
 const firstCheck='await expect(page.getByText("First")).toBeVisible();';
 const steps=[{id:'observe',step_order:1,step_type:'web',action:'Inspect the form',expected_result:'First is visible'},
  {id:'fill',step_order:2,step_type:'web',action:'Fill First',expected_result:'Saved is visible'}];
 const f=fixture({steps,catalog:targetTools,navigation:{content:[...native(goto).content,{type:'text',text:'### Snapshot\n- [Snapshot](artifacts/page.yml)'}]},
  actor:(request,count)=>{
   const payload=JSON.parse(request.prompt);
   if(count===1)return {tool:{name:'browser_verify_text_visible',arguments:{text:'First'}}};
   if(count===2)return {done:true};
   if(count===6){assert.equal(payload.latest_observation.tool,'browser_type');assert.equal(payload.host_feedback,undefined);return {done:true};}
   assert.equal(request.step.id,'fill');assert.equal(f.saved.length,1);
   assert.equal(payload.latest_observation.tool,'browser_verify_text_visible');
   assert.equal(payload.current_page_snapshot.tool,'browser_snapshot');
   assert.match(payload.current_page_snapshot.result.content[0].text,/textbox "First" \[ref=e16\]/);
   assert.equal(f.calls.filter(item=>item.name==='browser_type').length,0);
   if(count===3){assert.equal(payload.host_feedback,undefined);return {response:{tool:{name:'browser_type',arguments:{target:'e16',text:'Ada'}}},completion:'A copied response envelope is not a native call.'};}
   assert.equal(payload.host_feedback.code,'AUTOMATION_UPSTREAM_TOOL_INVALID');
   assert.ok(payload.host_feedback.message);
   if(count===4)return {tool:{name:'browser_type',arguments:{target:16,text:'Ada'}}};
   if(count===5)return {tool:{name:'browser_type',arguments:{target:'e16',text:'Ada'}}};
   throw Error('Unexpected actor decision');
  },call:async name=>name==='browser_snapshot'?inlineSnapshot:name==='browser_verify_text_visible'?native(firstCheck):native(fill('First','Ada')),
  source:request=>({automation_code:request.step.id==='observe'?[goto,firstCheck].join('\n'):[fill('First','Ada'),verify].join('\n')})});
 const result=await f.run();
 assert.equal(result.updates.length,2);
 assert.deepEqual(f.calls.map(item=>item.name),['browser_navigate','browser_snapshot','browser_verify_text_visible','browser_type']);
 assert.deepEqual(f.calls.filter(item=>item.name==='browser_type').map(item=>item.args.target),['e16']);
 assert.equal(f.closed,1);
});

test('ambiguous blocked responses never dispatch speculative mutations or force a successful authoring result',async()=>{
 const f=fixture({catalog:targetTools,actor:(request,count)=>{
  if(count>1){const payload=JSON.parse(request.prompt);assert.equal(payload.host_feedback.code,'AUTOMATION_UPSTREAM_TOOL_INVALID');assert.match(payload.host_feedback.message,/never both/);}
  return {blocked_reason:'Need the actual native ref before typing.',done:false,tool_calls:[{name:'browser_type',arguments:{target:'e2',text:'Ada'}},{name:'browser_click',arguments:{target:'e3'}}]};
 }});
 await assert.rejects(f.run(),{code:'AUTOMATION_UPSTREAM_BUILD_INCOMPLETE'});
 assert.equal(f.actors,3);assert.deepEqual(f.calls.map(item=>item.name),['browser_navigate']);
 assert.equal(f.saved.length,0);assert.equal(f.requests.some(item=>item.phase==='upstream_source'),false);assert.equal(f.closed,1);
});

test('configured model mocks discover the original upstream function catalog through nativeTools',async()=>{
 const f=fixture({catalog:targetTools,actor:(request,count)=>{
  assert.ok(Array.isArray(request.nativeTools));
  const discovered=request.nativeTools.find(tool=>tool.name==='browser_type');
  assert.equal(discovered,targetTools.find(tool=>tool.name==='browser_type'));
  assert.deepEqual(discovered.inputSchema.required,['target','text']);
  const packet=JSON.parse(request.prompt);
  assert.deepEqual(packet.available_tools,request.nativeTools.map(tool=>tool.name));
  assert.equal(packet.tools,undefined,'full schemas reach the provider function channel instead of a duplicated prompt field');
  return count===1?{tool:{name:discovered.name,arguments:{target:'e16',text:'Ada'}}}:{done:true};
 },call:async()=>native(fill('First','Ada')),source:[goto,fill('First','Ada'),verify].join('\n')});
 await f.run();
 assert.deepEqual(f.calls.filter(item=>item.name==='browser_type').map(item=>item.args),[{target:'e16',text:'Ada'}]);
 assert.equal(f.saved.length,1);assert.equal(f.closed,1);
});

test('a native click ends its old batch and the next decision uses the returned page before dispatching another target',async()=>{
 const click='await page.getByRole("button",{name:"Save"}).click();';
 const check='await expect(page.getByText("Saved")).toBeVisible();';
 const f=fixture({actor:(request,count)=>{
  const packet=JSON.parse(request.prompt);
  if(count===1)return {tool_calls:[{name:'browser_click',arguments:{ref:'save'}},{name:'browser_click',arguments:{ref:'stale-delete'}}]};
  if(count===2){
   assert.equal(packet.latest_observation.tool,'browser_click');
   assert.match(packet.latest_observation.result.content.map(block=>block.text).join('\n'),/CURRENT_SAVED_PAGE/);
   assert.equal(packet.host_feedback.code,'AUTOMATION_UPSTREAM_REPLAN_AFTER_ACTION');
   assert.equal(packet.host_feedback.undispatched_batch_calls,1);
   assert.match(packet.host_feedback.message,/Do not repeat the completed action/);
   return {tool:{name:'browser_verify_text_visible',arguments:{text:'Saved'}}};
  }
  return {done:true};
 },call:async name=>name==='browser_click'?{content:[...native(click).content,{type:'text',text:'### Snapshot\n- status "CURRENT_SAVED_PAGE Saved"'}]}:native(check),source:[goto,click,check].join('\n')});
 const result=await f.run();
 assert.deepEqual(f.calls.map(call=>[call.name,call.args.ref]),[['browser_navigate',undefined],['browser_click','save'],['browser_verify_text_visible',undefined]]);
 assert.equal(result.side_effects.browser_actions,1);assert.equal(f.actors,3);assert.equal(f.saved.length,1);
});

test('a submitting native text input ends its old batch without replaying the submitted value',async()=>{
 const submit='await page.getByLabel("First").fill("Ada");\nawait page.getByLabel("First").press("Enter");';
 const submittingTools=tools.map(tool=>tool.name==='browser_type'?{...tool,inputSchema:{...tool.inputSchema,properties:{...tool.inputSchema.properties,submit:{type:'boolean'}}}}:tool);
 const f=fixture({catalog:submittingTools,actor:(request,count)=>{
  if(count===1)return {tool_calls:[{name:'browser_type',arguments:{ref:'e16',text:'Ada',submit:true}},{name:'browser_click',arguments:{ref:'stale-submit'}}]};
  const packet=JSON.parse(request.prompt);assert.equal(packet.host_feedback.completed_tool,'browser_type');return {done:true};
 },call:async()=>native(submit),source:[goto,submit,verify].join('\n')});
 await f.run();
 assert.deepEqual(f.calls.map(call=>call.name),['browser_navigate','browser_type']);assert.equal(f.saved.length,1);assert.equal(f.actors,2);
});

test('unrepresentable native tab and dialog actions return source-capability feedback before dispatch',async()=>{
 const original=require('../../../platform/backend/test/fixtures/upstreamPlaywrightMcpTools.v0.0.84.json');
 const unsupported=[...['new','select','close'].map(action=>({name:'browser_tabs',arguments:{action}})),{name:'browser_handle_dialog',arguments:{accept:true}}];
 for(const request of unsupported){
  const f=fixture({catalog:original,actor:(model,count)=>{
   if(count===1)return {tool:request};
   const packet=JSON.parse(model.prompt);assert.equal(packet.host_feedback.code,'AUTOMATION_UPSTREAM_TOOL_INVALID');
   assert.match(packet.host_feedback.message,/runtime|capability/);assert.match(packet.host_feedback.message,/No browser action was dispatched/);
   assert.equal(f.calls.length,1);return {done:true};
  },call:async()=>{throw new Error('Unsupported action must not reach native transport');},source:[goto,verify].join('\n')});
  await f.run();assert.deepEqual(f.calls.map(call=>call.name),['browser_navigate']);assert.equal(f.saved.length,1);
 }
});

test('native tab listing keeps its original schema and remains available during read-only inspection',async()=>{
 const original=require('../../../platform/backend/test/fixtures/upstreamPlaywrightMcpTools.v0.0.84.json');
 const tabTool=original.find(tool=>tool.name==='browser_tabs');
 const {toolsForPolicy,validateRequest}=require("../../backend/lib/upstream/automationUpstreamEngineer");
 const catalog=toolsForPolicy(original,false);assert.equal(catalog.find(tool=>tool.name==='browser_tabs'),tabTool);
 assert.deepEqual(validateRequest({name:'browser_tabs',arguments:{action:'list'}},new Map(catalog.map(tool=>[tool.name,tool])),{interactive:false,startUrl}),{action:'list'});
 for(const action of ['new','select','close'])assert.throws(()=>validateRequest({name:'browser_tabs',arguments:{action}},new Map(catalog.map(tool=>[tool.name,tool])),{interactive:false,startUrl}),{code:'AUTOMATION_UPSTREAM_TOOL_INVALID'});
});

test('native tab listing and independent read-only checks still share one bounded actor batch',async()=>{
 const original=require('../../../platform/backend/test/fixtures/upstreamPlaywrightMcpTools.v0.0.84.json');
 const f=fixture({catalog:original,actor:(_request,count)=>count===1?{tool_calls:[{name:'browser_tabs',arguments:{action:'list'}},{name:'browser_snapshot',arguments:{}}]}:{done:true},
  call:async name=>({content:[{type:'text',text:name==='browser_tabs'?'One existing tab':'### Snapshot\n- status "Saved"'}]}),source:[goto,verify].join('\n')});
 await f.run();assert.deepEqual(f.calls.map(call=>call.name),['browser_navigate','browser_tabs','browser_snapshot']);assert.equal(f.actors,2);assert.equal(f.saved.length,1);
});
