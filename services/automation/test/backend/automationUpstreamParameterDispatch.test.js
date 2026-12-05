const test=require('node:test');
const assert=require('node:assert/strict');
const {resolveSecretReferences,buildWithUpstreamPlaywright}=require("../../backend/lib/upstream/automationUpstreamEngineer");
const {inspectExecutablePlan}=require('../../backend/services/automationReadiness.service');
const env='HELLOTEST_R_PASSWORD',secret='synthetic-password-for-native-dispatch-only';
const references={'@r.password':env},secrets={[env]:secret},values={'r.first':'Alex','r.last':"O'Neil",'r.template':'Welcome','r.literal':'@r.next','r.next':'expanded-only-if-authored','r.email':'reader@r.first.test','r.url':'https://app.test/next'};
const resolve=(name,args)=>resolveSecretReferences(name,args,references,secrets,values);

test('only native data fields resolve scoped public inputs and composites while selectors, descriptions and regex remain exact',()=>{
 const text="Welcome for Alex O'Neil",template='@r.template for @r.first @r.last';
 for(const [name,args,expected]of [
  ['browser_type',{ref:'@r.first',text:'@r.first'},{ref:'@r.first',text:'Alex'}],
  ['browser_fill_form',{fields:[{target:'@r.first',name:'@r.first',value:template}]},{fields:[{target:'@r.first',name:'@r.first',value:text}]}],
  ['browser_verify_value',{target:'@r.first',element:'@r.first',value:template},{target:'@r.first',element:'@r.first',value:text}],
  ['browser_verify_element_visible',{role:'heading',accessibleName:template},{role:'heading',accessibleName:text}],
  ['browser_verify_text_visible',{text:template},{text}],
  ['browser_verify_list_visible',{target:'@r.first',items:['@r.first',template]},{target:'@r.first',items:['Alex',text]}],
  ['browser_wait_for',{text:template,textGone:'@r.first',time:3},{text,textGone:'Alex',time:3}],
  ['browser_find',{text:template,regex:'@r.first',maxResults:3},{text,regex:'@r.first',maxResults:3}],
  ['browser_select_option',{target:'@r.first',values:['@r.first',template]},{target:'@r.first',values:['Alex',text]}],
  ['browser_navigate',{url:'@r.url'},{url:'https://app.test/next'}],
  ['browser_click',{target:'@r.first',element:'@r.first'},{target:'@r.first',element:'@r.first'}]
 ])assert.deepEqual(resolve(name,args),expected,name);
});

test('inserted public email and token-like values are literal and never resolved for a second pass',()=>{
 assert.equal(resolve('browser_type',{text:'@r.literal'}).text,'@r.next');
 assert.equal(resolve('browser_type',{text:'@r.email'}).text,'reader@r.first.test');
 assert.equal(resolve('browser_type',{text:'Contact @r.email, token @r.literal'}).text,'Contact reader@r.first.test, token @r.next');
 assert.equal(resolve('browser_type',{text:'reader@r.first.test'}).text,'reader@r.first.test');
 assert.equal(resolve('browser_type',{text:'@r.password'}).text,env);assert.equal(resolve('browser_verify_value',{value:'@r.password'}).value,secret);
 assert.equal(resolve('browser_verify_text_visible',{text:'Value @r.password'}).text,'Value '+secret);
 assert.throws(()=>resolve('browser_type',{text:'prefix @r.password'}),{code:'AUTOMATION_UPSTREAM_PARAMETER_INVALID'});
 assert.throws(()=>resolve('browser_type',{text:'@r.missing'}),{code:'AUTOMATION_UPSTREAM_PARAMETER_INVALID'});
});

test('private values never dispatch through native choice tools that have no secret lookup',()=>{
 assert.throws(()=>resolve('browser_select_option',{target:'plan',values:['@r.password']}),{code:'AUTOMATION_UPSTREAM_PARAMETER_INVALID'});
 assert.throws(()=>resolve('browser_fill_form',{fields:[{type:'combobox',target:'plan',value:env}]}),{code:'AUTOMATION_UPSTREAM_PARAMETER_INVALID'});
 assert.equal(resolve('browser_fill_form',{fields:[{type:'textbox',target:'pwd',value:'@r.password'}]}).fields[0].value,env);
});

test('read-only accessible name checks resolve exact scoped keys and native protected snapshot markers',()=>{
 for(const accessibleName of ['@r.password',env,`<secret>${env}</secret>`]){
  assert.deepEqual(resolve('browser_verify_element_visible',{role:'heading',accessibleName}),{role:'heading',accessibleName:secret});
 }
 assert.deepEqual(resolve('browser_verify_element_visible',{role:'button',accessibleName:`@r.template for <secret>${env}</secret>`}),
  {role:'button',accessibleName:`Welcome for ${secret}`});
 const marker=`<secret>${env}</secret>`;
 assert.deepEqual(resolve('browser_click',{ref:'e1',element:marker}),{ref:'e1',element:marker});
 assert.deepEqual(resolve('browser_find',{regex:marker}),{regex:marker});
 assert.deepEqual(resolveSecretReferences('browser_verify_element_visible',{role:'heading',accessibleName:marker},{},secrets),
  {role:'heading',accessibleName:marker});
});

for(const scenario of ['plain field','independent privacy option','recorded grouped Project details','live grouped Project details','unproved grouped scope','refreshed editor reference','authored second editor write'])test(`a protected rich textbox preserves the authored checks for ${scenario}`,async()=>{
 const liveProjectStep=scenario==='live grouped Project details';
 const unprovedScope=scenario==='unproved grouped scope';
 const exactProjectStep=unprovedScope||liveProjectStep||scenario==='recorded grouped Project details';
 const secondEditorWrite=scenario==='authored second editor write';
 const includesPrivacy=scenario!=='plain field'&&!secondEditorWrite;
 const refreshed=scenario==='refreshed editor reference';
 const currentEditorRef=refreshed?'e18':'e8';
 const description='Fictional internal description used only inside this native fixture.';
 const project='Fictional project fixture';
 const pm='HELLOTEST_T_PROJECT_NAME', dm='HELLOTEST_T_PROJECT_DESCRIPTION';
 const state={references:{'@t.project_name':pm,'@t.project_description':dm},secretBindings:{[pm]:'t.project_name',[dm]:'t.project_description'},
  secrets:{[pm]:project,[dm]:description}};
 const page=(code,snapshot)=>snapshot?{content:[{type:'text',text:`${native(code).content[0].text}\n### Snapshot\n${snapshot}`}]}:native(code);
 const controls='- textbox "Project name" [ref=e7]\n- textbox "Project description" [ref=e8]'
  +(includesPrivacy?'\n- combobox "Project type" [ref=e9]:\n  - option "Private — only you" [selected]':'');
 const currentControls=controls.replace('[ref=e8]',`[ref=${currentEditorRef}]`);
 const writeName='await page.getByRole("textbox",{name:"Project name"}).fill(process.env.HELLOTEST_T_PROJECT_NAME);';
 const writeDescription='await page.getByRole("textbox",{name:"Project description"}).fill(process.env.HELLOTEST_T_PROJECT_DESCRIPTION);';
 const nameCheck='await expect(page.getByRole("textbox",{name:"Project name"})).toHaveValue(process.env.HELLOTEST_T_PROJECT_NAME);';
 const valueError={isError:true,content:[{type:'text',text:'### Error\nError: browserBackend.callTool: Error: Node is not an <input>, <textarea> or <select> element\nCall log:\n  - waiting for locator(\'aria-ref=e8\')'}]};
 const optionError={isError:true,content:[{type:'text',text:'### Error\nExpected value "Private — only you", but got "private"'}]};
 const catalog=[...tools,{name:'browser_snapshot',inputSchema:{type:'object',properties:{target:{type:'string'}},additionalProperties:false}},
  {name:'browser_fill_form',inputSchema:{type:'object',properties:{fields:{type:'array'}},required:['fields']}},
  {name:'browser_verify_value',inputSchema:{type:'object',properties:{target:{type:'string'},value:{type:'string'}},required:['target','value']}}];
 const calls=[],requests=[];
 const richProbeTurn=exactProjectStep?4:3;
 let turns=0, sourceAttempts=0;
 const openSetup={id:'open-setup',step_order:4,step_type:'web',action:'Open the project setup page',expected_result:'The form presents its fields.'};
 const result=await buildWithUpstreamPlaywright({
  startUrl,interactive:true,parameterBindings:state,steps:[...(exactProjectStep?[openSetup]:[]),{id:'details',step_order:exactProjectStep?5:1,step_type:'web',
   action:unprovedScope?'Set Project name to @t.project_name, and in the application editor set Project description to @t.project_description (retain platform Web).'
    :liveProjectStep?'Complete project details: enter Project name=@t.project_name; enter Project description=@t.project_description; retain project type Private — only you'
    :exactProjectStep?'In the Project details, enter @t.project_name in Project name, retain the Private — only you project type, and enter @t.project_description in Project description'
    :'On the creation form, enter Project name = @t.project_name and Project description = @t.project_description'
    +(includesPrivacy?', and confirm the project type remains Private — only you':'')
    +(secondEditorWrite?', then type @t.project_description into Project description again':''),
   expected_result:unprovedScope?'The form shows Project name=@t.project_name, and Project description=@t.project_description on the Web application row; project type remains Private — only you.'
    :liveProjectStep?'The Project name field shows @t.project_name, Project description shows @t.project_description, and the project type selection indicates Private — only you'
    :exactProjectStep?'The form shows Project name = @t.project_name; Project type remains Private — only you; Project description = @t.project_description'
    :'Project name shows @t.project_name, Project description shows @t.project_description'
    +(includesPrivacy?', and the project type indicates Private — only you':''),
   parameter_references:['t.project_name','t.project_description']}],
  redact:text=>text.replaceAll(description,'[private parameter value]').replaceAll(project,'[private parameter value]'),
  validate:inspectExecutablePlan,
  browser:{tools:catalog,close:async()=>{},call:async(name,args)=>{
   calls.push({name,args});
   if(name==='browser_navigate')return page(goto,controls);
   if(name==='browser_fill_form')return args.fields[0].target==='e7'
    ?page(writeName,controls):page(writeDescription,refreshed?currentControls:undefined);
   if(name==='browser_type'&&secondEditorWrite)return page(writeDescription,currentControls);
   if(name==='browser_verify_value')return args.target==='e7'?page(nameCheck):args.target==='e9'?optionError:valueError;
   if(name==='browser_snapshot'){
    assert.deepEqual(args,includesPrivacy?{}:{target:'e8'});
    return page('',includesPrivacy?currentControls:'- textbox "Project description" [active] [ref=e8]');
   }
   assert.equal(name,'browser_verify_text_visible');
   assert.equal(args.text,description);
   return {content:[{type:'text',text:'### Result\nDone'}]};
  }},
  complete:async request=>{
   requests.push(request);
   if(request.phase==='upstream_browser_actor'){
    if(request.step.id===openSetup.id)return {done:true};
    const packet=JSON.parse(request.prompt);
    if(++turns===1)return {tool:{name:'browser_fill_form',arguments:{fields:[
     {target:'e7',name:'Project name',type:'textbox',value:'@t.project_name'},
     {target:'e8',name:'Project description',type:'textbox',value:'@t.project_description'}]}}};
    if(turns===2)return {tool:{name:'browser_verify_value',arguments:{target:'e7',value:'@t.project_name'}}};
    if(exactProjectStep&&turns===3)return {tool:{name:'browser_verify_value',arguments:{target:'e9',value:'Private — only you'}}};
    if(turns===richProbeTurn){
     if(exactProjectStep)assert.equal(packet.host_feedback.code,'AUTOMATION_UPSTREAM_SELECTED_OPTION_LABEL_OBSERVED');
     return {tool:{name:'browser_verify_value',arguments:{target:currentEditorRef,value:'@t.project_description'}}};
    }
    if(unprovedScope){
     if(turns===richProbeTurn+2)assert.equal(packet.host_feedback.code,'AUTOMATION_UPSTREAM_FORM_SCOPE_UNCONFIRMED');
     return {done:true};
    }
    assert.equal(exactProjectStep,false,'a fully evidenced grouped form hands off without another model decision');
    if(!secondEditorWrite||turns!==richProbeTurn+2){
     assert.deepEqual(packet.rich_text_assertions_pending_execution,[{control:'Project description',reference:'@t.project_description'}]);
    }
    if(turns===richProbeTurn+1){
     assert.equal(packet.host_feedback.code,'AUTOMATION_UPSTREAM_EDITOR_TEXT_NEEDS_REPLAY');
     return {tool:{name:'browser_type',arguments:{ref:currentEditorRef,text:'@t.project_description'}}};
    }
    if(secondEditorWrite){
     if(turns===richProbeTurn+2){
      assert.deepEqual(packet.rich_text_assertions_pending_execution,[]);
      return {tool:{name:'browser_verify_value',arguments:{target:currentEditorRef,value:'@t.project_description'}}};
     }
     assert.equal(packet.host_feedback.code,'AUTOMATION_UPSTREAM_EDITOR_TEXT_NEEDS_REPLAY');
     return {done:true};
    }
    if(turns===richProbeTurn+2){
     assert.equal(packet.host_feedback.code,'AUTOMATION_UPSTREAM_TEXT_ALREADY_CONFIRMED');
     if(!includesPrivacy)return {done:true};
     return {tool:{name:'browser_type',arguments:{ref:'e7',text:'@t.project_name'}}};
    }
    if(turns===richProbeTurn+3){
     assert.equal(packet.host_feedback.code,'AUTOMATION_UPSTREAM_TEXT_ALREADY_CONFIRMED');
     if(includesPrivacy)return {tool:{name:'browser_verify_text_visible',arguments:{text:'Private — only you'}}};
    }
    if(includesPrivacy)assert.equal(packet.host_feedback.code,'AUTOMATION_UPSTREAM_SELECTED_OPTION_LABEL_OBSERVED');
    return {done:true};
   }
   if(request.phase==='upstream_source'){
    if(request.step.id===openSetup.id)return {automation_code:goto+'\nawait expect(page.getByRole("textbox",{name:"Project name",exact:true})).toBeVisible();'};
    const packet=JSON.parse(request.prompt);
    assert.match(packet.rich_text_assertions.source[0],/toHaveText\(params\["t\.project_description"\]\)/);
    const source=[...(exactProjectStep?[]:[goto]),writeName,writeDescription,...(secondEditorWrite?[writeDescription]:[]),nameCheck].join('\n').replaceAll('process.env.HELLOTEST_T_PROJECT_NAME','params["t.project_name"]')
     .replaceAll('process.env.HELLOTEST_T_PROJECT_DESCRIPTION','params["t.project_description"]');
    if(++sourceAttempts===1)return {automation_code:source+
     '\nawait expect(page.getByRole("textbox",{name:"Project description"})).toHaveValue(params["t.project_description"]);'};
    assert.match(packet.feedback,/rich text control has no scalar DOM value/);
    return {automation_code:source};
   }
   const packet=JSON.parse(request.prompt.slice(request.prompt.indexOf('{"task":')));
   return {schema:'hellotest.playwrightInstructionMapping.v1',steps:packet.steps.map(step=>({step_id:step.step_id,source_sha256:step.source_sha256,instructions:step.operations.map(op=>({operation_id:op.operation_id,kind:op.kind,depth:op.depth,label:'Observed instruction',args:[]}))}))};
  }});
 assert.deepEqual(calls.map(call=>call.name),['browser_navigate','browser_fill_form','browser_fill_form','browser_verify_value',
  ...(exactProjectStep?['browser_snapshot']:[]),'browser_verify_value',...(exactProjectStep||refreshed?[]:['browser_snapshot']),'browser_verify_text_visible',
  ...(secondEditorWrite?['browser_type','browser_verify_value','browser_verify_text_visible']:[])]);
 assert.deepEqual(calls.filter(call=>call.name==='browser_verify_value').map(call=>call.args.target),
  ['e7',currentEditorRef,...(secondEditorWrite?[currentEditorRef]:[])]);
 assert.equal(result.side_effects.browser_actions,secondEditorWrite?3:2);
 assert.equal(result.browser_evidence.live_validation.status,unprovedScope?'blocked':'observed');
 if(unprovedScope)assert.match(result.browser_evidence.live_validation.reason,/authored form scope or retained state/);
 else assert.equal(result.browser_evidence.sections.at(-1).expected_result_evidence,'source_assertions_pending_execution');
 assert.match(result.updates.at(-1).automation_code,/toHaveValue\(params\["t\.project_name"\]\)/);
 assert.match(result.updates.at(-1).automation_code,/toHaveText\(params\["t\.project_description"\]\)/);
 if(exactProjectStep&&!unprovedScope){
  assert.equal(result.updates.at(-1).automation_code.match(/\.toHaveValue\(/g)?.length,1);
  assert.match(result.updates.at(-1).automation_code,/getByRole\("textbox", \{ name: "Project name", exact: true \}\)\)\.toHaveValue/);
 }
 if(includesPrivacy)assert.match(result.updates.at(-1).automation_code,/locator\("option:checked"\)\)\.toHaveText\("Private — only you"\)/);
 assert.doesNotMatch(JSON.stringify({requests,result}),/Fictional internal description|Fictional project fixture/);
});

test('authored repeated edits and a newer reset check both allow a fresh native text write',async()=>{
 const ref='e16';
 const fill='await page.getByLabel("Email address").fill("Alex");';
 const verified='await expect(page.getByLabel("Email address",{exact:true})).toHaveValue("Alex");';
 const snapshot=(code)=>({content:[{type:'text',text:`${native(code).content[0].text}\n### Snapshot\n- textbox "Email address" [ref=${ref}]: Alex`}]});
 const batch={tool:{name:'browser_fill_form',arguments:{fields:[{target:ref,name:'Email address',type:'textbox',value:'@r.first'}]}}};
 const verify={tool:{name:'browser_verify_value',arguments:{target:ref,value:'@r.first'}}};
 const repeat={tool:{name:'browser_type',arguments:{ref,text:'@r.first'}}};
 const catalogue=[...tools,
  {name:'browser_snapshot',inputSchema:{type:'object',properties:{},additionalProperties:false}},
  {name:'browser_fill_form',inputSchema:{type:'object',properties:{fields:{type:'array'}},required:['fields']}},
  {name:'browser_verify_value',inputSchema:{type:'object',properties:{target:{type:'string'},value:{type:'string'}},required:['target','value']}}];
 for(const reset of [false,true]){
  const calls=[];
  let checks=0, turns=0;
  const built=await buildWithUpstreamPlaywright({startUrl,interactive:true,parameterBindings:{parameterValues:{'r.first':'Alex'}},
   steps:[{id:'current',step_order:1,step_type:'web',parameter_references:['r.first'],
    action:'Fill the Email address field with @r.first'+(reset?'':' and then type @r.first into Email address again'),
    expected_result:'The Email address field retains @r.first.'}],
   validate:inspectExecutablePlan,
   browser:{tools:catalogue,close:async()=>{},call:async name=>{
    calls.push(name);
    if(name==='browser_navigate')return snapshot(goto);
    if(name==='browser_fill_form'||name==='browser_type')return snapshot(fill);
    if(reset&&++checks===2)return {isError:true,content:[{type:'text',text:'### Error\nExpected the configured input value; received empty text.'}]};
    return native(verified);
   }},complete:async request=>{
    if(request.phase==='upstream_browser_actor'){
     ++turns;
     if(turns===1)return batch;
     if(turns===2||reset&&turns===3)return verify;
     if(turns===(reset?4:3))return repeat;
     if(turns===(reset?5:4))return verify;
     return {done:true};
    }
    if(request.phase==='upstream_source')return {automation_code:[goto,fill,fill,verified].join('\n')};
    const packet=JSON.parse(request.prompt.slice(request.prompt.indexOf('{"task":')));
    return {schema:'hellotest.playwrightInstructionMapping.v1',steps:packet.steps.map(step=>({step_id:step.step_id,source_sha256:step.source_sha256,instructions:step.operations.map(op=>({operation_id:op.operation_id,kind:op.kind,depth:op.depth,label:'Observed instruction',args:[]}))}))};
   }});
  assert.equal(calls.filter(name=>name==='browser_type').length,1);
  assert.equal(built.side_effects.browser_actions,2);
 }
});

test('a mixed retry recovers the exact protected textbox and rejects masks on unrelated reads',async()=>{
 const appBinding='HELLOTEST_R_APP_NAME',appValue='Fictional application fixture';
 const mask='[private parameter value]';
 const fillFields=[{target:'e1',name:'Project name',type:'textbox',value:'@r.first'},{target:'e2',name:'App Name',type:'textbox',value:'@r.app_name'}];
 const verify=(target,value)=>({tool:{name:'browser_verify_value',arguments:{target,type:'textbox',element:'App Name',value}}});
 const fill=fields=>({tool:{name:'browser_fill_form',arguments:{fields}}});
 const projectSource='await page.getByRole("textbox",{name:"Project name",exact:true}).fill("Alex");';
 const appLocator='page.getByRole("textbox",{name:"App Name",exact:true})';
 const appSource=`await ${appLocator}.fill(process.env.${appBinding});`;
 const projectCheck='await expect(page.getByRole("textbox",{name:"Project name",exact:true})).toHaveValue("Alex");';
 const appCheck=`await expect(${appLocator}).toHaveValue(process.env.${appBinding});`;
 const snapshot=code=>({content:[{type:'text',text:`${native(code).content[0].text}\n### Snapshot\n- textbox "Project name" [ref=e1]\n- textbox "App Name" [ref=e2]`}]});
 const calls=[],modelRequests=[];
 let actorTurn=0,appChecks=0,appWrites=0;
 const built=await buildWithUpstreamPlaywright({
  startUrl,interactive:true,steps:[{id:'partial-retry',step_order:1,step_type:'web',
   action:'Set Project name to @r.first and App Name to @r.app_name.',
   expected_result:'Project name shows @r.first; App Name shows @r.app_name.',parameter_references:['r.first','r.app_name']}],
  parameterBindings:{parameterValues:{'r.first':'Alex'},secrets:{[appBinding]:appValue},
   secretBindings:{[appBinding]:'r.app_name'},references:{'@r.app_name':appBinding}},
  redact:text=>text.replaceAll(appValue,'[private parameter value]'),validate:inspectExecutablePlan,
  browser:{tools:[...tools,
   {name:'browser_fill_form',inputSchema:{type:'object',required:['fields'],properties:{fields:{type:'array'}}}},
   {name:'browser_verify_text_visible',inputSchema:{type:'object',required:['text'],properties:{text:{type:'string'}}}},
   {name:'browser_verify_value',inputSchema:{type:'object',required:['target','type','element','value'],properties:{target:{type:'string'},type:{enum:['textbox']},element:{type:'string'},value:{type:'string'}}}}
  ],close:async()=>{},call:async(name,args)=>{
   calls.push({name,args});
   if(name==='browser_navigate')return snapshot(goto);
   if(name==='browser_fill_form'){
    if(args.fields[0].target==='e1')return snapshot(projectSource);
    appWrites++;
    return snapshot(appSource);
   }
   if(name==='browser_type'){
    assert.equal(args.ref,'e2');
    appWrites++;
    return snapshot(appSource);
   }
   assert.equal(name,'browser_verify_value');
   if(args.target==='e1'){
    assert.equal(args.value,'Alex');
    return native(projectCheck);
   }
   assert.equal(args.target,'e2');
   assert.equal(args.value,appValue);
   if(++appChecks===1)return {isError:true,content:[{type:'text',text:'### Error\nThe observed application field did not retain the configured input.'}]};
   return native(appCheck);
  }},complete:async request=>{
   modelRequests.push(request);
   if(request.phase==='upstream_browser_actor'){
    const packet=JSON.parse(request.prompt);
    switch(++actorTurn){
     case 1:return fill(fillFields);
     case 2:return verify('e1','@r.first');
     case 3:
      assert.deepEqual(packet.confirmed_form_inputs?.fields,[{control:'Project name',reference:'@r.first'}]);
      return {tool:{name:'browser_verify_text_visible',arguments:{text:mask}}};
     case 4:
      assert.equal(packet.host_feedback.code,'AUTOMATION_UPSTREAM_PARAMETER_INVALID');
      return verify('e1',mask);
     case 5:
      assert.equal(packet.host_feedback.code,'AUTOMATION_UPSTREAM_PARAMETER_INVALID');
      return verify('e2',mask);
     case 6:
      assert.equal(packet.latest_observation.tool,'browser_verify_value');
      assert.equal(packet.latest_observation.result.isError,true);
      return verify('e99',mask);
     case 7:
      assert.equal(packet.host_feedback.code,'AUTOMATION_UPSTREAM_PARAMETER_INVALID');
      return fill(fillFields);
     case 8:
      assert.deepEqual(packet.host_feedback.confirmed_controls,['Project name']);
      return {tool:{name:'browser_type',arguments:{ref:'e2',text:'@r.app_name'}}};
     case 9:return {tool:{name:'browser_type',arguments:{ref:'e1',text:'@r.first'}}};
     case 10:
      assert.deepEqual(packet.host_feedback.confirmed_controls,['Project name']);
      return verify('e2',mask);
     default:return {done:true};
    }
   }
   assert.equal(request.phase,'upstream_source');
   assert.equal(JSON.parse(request.prompt).native_emitted_code.match(/\.fill\(/g)?.length,3);
   return {automation_code:[goto,projectSource,appSource,appSource,projectCheck,appCheck].join('\n')
    .replaceAll(`process.env.${appBinding}`,'params["r.app_name"]')};
  }});
 assert.equal(appWrites,2);
 assert.equal(built.browser_evidence.live_validation.status,'observed');
 assert.deepEqual(calls.map(({name})=>name),['browser_navigate','browser_fill_form','browser_fill_form','browser_verify_value','browser_verify_value','browser_type','browser_verify_value']);
 assert.deepEqual(calls.filter(({name})=>name==='browser_fill_form').map(({args})=>args.fields.map(({target})=>target)),[['e1'],['e2']]);
 assert.equal(JSON.stringify({built,modelRequests}).includes(appValue),false);
});

const startUrl='https://app.test/start',goto=`await page.goto(${JSON.stringify(startUrl)});`;
const native=code=>({content:[{type:'text',text:'### Ran Playwright code\n```js\n'+code+'\n```'}]});
const tools=[
 {name:'browser_navigate',inputSchema:{type:'object',required:['url'],properties:{url:{type:'string'}},additionalProperties:false}},
 {name:'browser_type',inputSchema:{type:'object',required:['ref','text'],properties:{ref:{type:'string'},text:{type:'string'}},additionalProperties:false}},
 {name:'browser_verify_text_visible',inputSchema:{type:'object',required:['text'],properties:{text:{type:'string'}},additionalProperties:false}}
];
function fixture({actor,source,call,parameterValues=values}={}){
 const dispatched=[],requests=[],saved=[];let turns=0;
 const run=(overrides={})=>buildWithUpstreamPlaywright({steps:[{id:'employee',step_type:'web',step_order:1,action:'Enter @r.first',expected_result:'@r.template for @r.first @r.last is visible',parameter_references:['r.first','r.last','r.template','r.url']}],startUrl,interactive:true,
  parameterBindings:{references,secrets,secretBindings:{[env]:'r.password'},parameterValues},redact:text=>text.replaceAll(secret,'[private parameter value]'),validate:inspectExecutablePlan,
  browser:{tools,call:async(name,args)=>{dispatched.push({name,args});return call(name,args,dispatched.length);},close:async()=>{}},
  complete:async request=>{requests.push(request);if(request.phase==='upstream_browser_actor')return actor(request,++turns);if(request.phase==='upstream_source')return {automation_code:source};const packet=JSON.parse(request.prompt.slice(request.prompt.indexOf('{"task":')));return {schema:'hellotest.playwrightInstructionMapping.v1',steps:packet.steps.map(item=>({step_id:item.step_id,source_sha256:item.source_sha256,instructions:item.operations.map(op=>({operation_id:op.operation_id,kind:op.kind,depth:op.depth,label:'Observed instruction',args:[]}))}))};},onSection:async update=>saved.push(update),...overrides});
 return {run,dispatched,requests,saved};
}

test('the native MCP receives actual first-name and composite data while saved executable source remains symbolic',async()=>{
 const fill='await page.getByLabel("First name").fill("Alex");',check='await expect(page.getByText("Welcome for Alex O\'Neil")).toBeVisible();';
 const state=fixture({actor:(_request,count)=>count===1?{tool_calls:[{name:'browser_type',arguments:{ref:'first',text:'@r.first'}},{name:'browser_verify_text_visible',arguments:{text:'@r.template for @r.first @r.last'}}]}:{done:true},call:(name,args)=>native(name==='browser_navigate'?goto:name==='browser_type'?fill:check),source:[goto,fill,check].join('\n')});
 const result=await state.run();
 assert.deepEqual(state.dispatched.map(item=>item.args),[{url:startUrl},{ref:'first',text:'Alex'},{text:"Welcome for Alex O'Neil"}]);
 assert.match(result.updates[0].automation_code,/fill\(params\["r\.first"\]\)/);assert.ok(result.updates[0].automation_code.includes('getByText((params["r.template"] + " for " + params["r.first"] + " " + params["r.last"]))'));
 assert.equal(state.saved.length,1);assert.doesNotMatch(JSON.stringify({requests:state.requests,result}),new RegExp(secret));
});

test('public navigation resolves before origin admission and an external resolved URL never dispatches',async()=>{
 const next=values['r.url'],navigate=`await page.goto(${JSON.stringify(next)});`,check=`await expect(page).toHaveURL(${JSON.stringify(next)});`;
 const navigationStep={id:'employee',step_type:'web',step_order:1,action:'Navigate to @r.url',expected_result:'The current URL equals @r.url',parameter_references:['r.url']};
 const state=fixture({actor:(_request,count)=>count===1?{tool:{name:'browser_navigate',arguments:{url:'@r.url'}}}:{done:true},call:(_name,args)=>native(args.url===startUrl?goto:navigate),source:[goto,navigate,check].join('\n')});
 const result=await state.run({steps:[navigationStep]});assert.equal(state.dispatched[1].args.url,next);assert.match(result.updates[0].automation_code,/goto\(params\["r\.url"\]\)/);
 const external=fixture({actor:()=>({tool:{name:'browser_navigate',arguments:{url:'@r.url'}}}),call:()=>native(goto),parameterValues:{...values,'r.url':'https://external.test/private'}});
 await assert.rejects(external.run({steps:[navigationStep]}),{code:'AUTOMATION_UPSTREAM_NAVIGATION_DENIED'});assert.deepEqual(external.dispatched.map(item=>item.name),['browser_navigate']);
});

test('a public parameter alias cannot smuggle an unauthorized native secret key through resolution',async()=>{
 const state=fixture({parameterValues:{...values,'r.first':env},actor:(request,count)=>{
  const packet=JSON.parse(request.prompt);assert.deepEqual(packet.private_parameter_tokens,{});
  if(count===1)return {tool:{name:'browser_type',arguments:{ref:'employee-name',text:'@r.first'}}};
  assert.equal(packet.host_feedback.code,'AUTOMATION_UPSTREAM_PRIVATE_BINDING_SCOPE');return {blocked_reason:'The requested private alias is outside the authored section.'};
 },call:()=>native(goto),source:'await page.getByLabel("First name").fill(process.env.HELLOTEST_R_PASSWORD);\nawait expect(page.getByLabel("First name")).toHaveValue(process.env.HELLOTEST_R_PASSWORD);'});
 await assert.rejects(state.run(),{code:'AUTOMATION_UPSTREAM_PRIVATE_BINDING_SCOPE'});assert.deepEqual(state.dispatched.map(item=>item.name),['browser_navigate']);assert.equal(state.saved.length,0);
 assert.doesNotMatch(JSON.stringify(state.requests),new RegExp(secret));
});
