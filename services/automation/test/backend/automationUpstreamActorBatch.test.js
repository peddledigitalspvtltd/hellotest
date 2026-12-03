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
  browser:{tools:catalog,call:async(name,args)=>{calls.push({name,args});return name==='browser_navigate'?navigation:call(name,args,calls);},close:async()=>{closed++;}},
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
  },call:async(name,args)=>name==='browser_click'?observed(args.ref==='e1'?open:save,page):native(verify),source:request=>{
   assert.equal(JSON.parse(request.prompt).confirmed_authored_actions,2);
   return {automation_code:[goto,open,save,verify].join('\n')};
  }});
 const built=await f.run();
 assert.deepEqual(f.calls.filter(call=>call.name==='browser_click').map(call=>call.args.ref),['e1','e2']);
 assert.equal(built.side_effects.browser_actions,2);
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
  if(count===2){assert.match(request.prompt,/between 1 and 6/);return {tool:type('e16','Ada')};}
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
