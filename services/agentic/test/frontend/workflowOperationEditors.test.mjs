import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {workflowEditorFixture,workflowEditorRoot} from './helpers/workflowEditorFixture.mjs';
const definitions=JSON.parse(readFileSync(new URL('../../shared/workflowNodeKinds.json',import.meta.url),'utf8')).kinds;
const http={id:'http',name:'Managed HTTP',kind:'http',url:'https://api.test/base',authenticated:true,methods:['GET','POST'],tools:[],timeoutMs:12000};
const server={id:'mcp',name:'Managed MCP',kind:'mcp',url:'https://mcp.test',authenticated:true,methods:[],tools:['allowed'],toolDefinitions:[{name:'allowed',description:'Approved project tool',inputSchema:{type:'object'}},{name:'disabled',description:'Not enabled',inputSchema:{}}]};
const change=(fixture,label,value)=>fixture.control(label).props.onChange({target:{value}});

test('every canonical kind has an explicit editor owner and the canonical panel descriptor',()=>{
 const f=workflowEditorFixture(),{workflowOperationEditors,workflowOperationEditor}=f.registry();
 assert.deepEqual(Object.keys(workflowOperationEditors).sort(),Object.keys(definitions).sort());
 for(const [kind,entry]of Object.entries(workflowOperationEditors)){
  assert.deepEqual(entry.descriptor,definitions[kind]);
  assert.equal(entry.descriptor.ui.panel,definitions[kind].ui.panel);
  assert.equal(entry.owner==='operation',typeof entry.Fields==='function',kind);
  if(entry.Fields)assert.doesNotMatch(readFileSync(resolve(workflowEditorRoot,'operationEditors',entry.Fields.name+'.tsx'),'utf8'),/WorkflowOperationFields|workflowOperationEditor\(/,'A leaf cannot dispatch back into the former conditional owner');
 }
 assert.equal(workflowOperationEditor('unknown-future-kind'),undefined);
 assert.match(f.render({kind:'output'}).html,/Result title/);
});

test('flow editors persist merge failure policy, output projection and compatible loop settings', () => {
 const f = workflowEditorFixture();
 f.render({kind:'aggregator'});
 assert.equal(f.control('When an upstream branch fails').props.value,'allowPartial');
 f.render(definitions.aggregator.defaults);
 assert.equal(f.control('When an upstream branch fails').props.value,'fail');
 change(f,'When an upstream branch fails','allowPartial');
 assert.deepEqual(f.patches.pop(),{mergeMissingInput:'allowPartial'});
 f.render({kind:'output'});
 change(f,'Fields to show','customer.email, status');
 assert.deepEqual(f.patches.pop(),{resultFields:'customer.email, status'});
 const view = f.render({kind:'loop',loopAction:'workflow',loopItemFailure:'continue',loopBatchSize:2});
 assert.equal(f.control('Maximum items').props.max,100);
 assert.match(view.html,/100-batch execution limit/);
 change(f,'Action for each item','storyPackets');
 assert.deepEqual(f.patches.pop(),{loopAction:'storyPackets',loopBatchSize:1,loopItemFailure:undefined});
});

test('inactive and flow editors do not mount model, provider or artifact-resource queries',()=>{
 const f=workflowEditorFixture();for(const kind of ['wait','stop','aggregator','loop','transform','knowledgeTool','repositoryTool','testOpsTool','log','errorHandler']){f.render({kind});assert.equal(f.queries.length,0,kind);}
 f.render({kind:'artifactTask',artifactTask:'story-assurance'});assert.ok(f.queries.every(query=>query.enabled===false));
 f.render({kind:'artifactTask',artifactTask:'automation-engineer'});assert.equal(f.queries.find(query=>query.queryKey[0]==='workflow-test-environments').enabled,true);assert.equal(f.queries.some(query=>query.queryKey[0]==='workflow-test-data-sets'),false);
});

test('the Browser Quality Agent editor selects a project environment and explains its read-only scope', async () => {
 const f=workflowEditorFixture({testEnvironments:[{id:'qa',name:'Scoped QA',base_url:'https://qa.test'},{id:'missing',name:'Missing URL'}]});
 const view=f.render({kind:'qualityAgent',qualityAgentKind:'accessibility',testEnvironmentId:'qa'});
 assert.match(view.html,/Accessibility reviewer|Security observer|Web explorer/);
 assert.match(view.html,/Scoped QA/);
 assert.match(view.html,/Page path \(optional\)/);
 assert.match(view.html,/Browser input actions require an interactive run/);
 assert.doesNotMatch(view.html,/Missing URL|Credential reference|Allow form submission/);
 await f.queries.find(query=>query.queryKey[0]==='workflow-test-environments').queryFn({signal:new AbortController().signal});
 assert.deepEqual(f.calls[0][1],{project_id:'project',app_type_id:'app'});
});

test('merge, loop and wait own their dependent initialization patches without changing literal inputs',()=>{
 const f=workflowEditorFixture();f.render({kind:'aggregator'});change(f,'Merge inputs','combineMatching');assert.deepEqual(f.patches.pop(),{mergeMode:'combineMatching',mergeMatchFields:'[{"left":"id","right":"id"}]'});
 f.render({kind:'aggregator',mergeMatchFields:'[]'});change(f,'Merge inputs','combineMatching');assert.deepEqual(f.patches.pop(),{mergeMode:'combineMatching'});
 f.render({kind:'loop',loopAction:'workflow'});change(f,'Action for each item','transform');assert.deepEqual(f.patches.pop(),{loopAction:'transform',transformMapping:'{\n  "item": "$item"\n}'});
 f.render({kind:'loop',loopAction:'transform',transformMapping:''});change(f,'Action for each item','transform');assert.deepEqual(f.patches.pop(),{loopAction:'transform'});change(f,'Maximum items','0');assert.deepEqual(f.patches.pop(),{loopMaxIterations:0});
 f.render({kind:'wait',waitMs:0,timeoutMs:'1000'});assert.equal(f.control('Wait duration (ms)').props.value,'0');change(f,'Wait duration (ms)','2000');assert.deepEqual(f.patches.pop(),{waitMs:2000,timeoutMs:'3000'});change(f,'Wait duration (ms)','');assert.deepEqual(f.patches.pop(),{waitMs:''});
});

test('managed HTTP connections clear legacy secrets, bind Sprint scope and retain read-only web methods',()=>{
 const f=workflowEditorFixture({connections:[http]});f.render({kind:'apiTool',connectionId:'',credentialId:'old',apiAuth:'old',apiResource:'sprintStories'});change(f,'API connection','http');assert.deepEqual(f.patches.pop(),{connectionId:'http',credentialId:'',apiAuth:'',timeoutMs:'12000',apiUrl:'https://api.test/base/requirements?project_id=project&sprint_id=sprint&include_page=true&page_size=20',apiMethod:'GET'});
 f.render({kind:'apiAgent',connectionId:'http',apiMethod:'POST',apiBody:'{"flag":false}'});assert.equal(f.control('Request body JSON').props.value,'{"flag":false}');change(f,'Request body JSON','');assert.deepEqual(f.patches.pop(),{apiBody:''});
 f.render({kind:'webAgent',connectionId:'http'});assert.equal(f.control('HTTP method').props.children.length,1);change(f,'API connection','http');assert.equal(f.patches.pop().apiMethod,'GET');
});

test('MCP tool editor advertises only project-enabled tools and respects execution permission',()=>{
 const f=workflowEditorFixture({connections:[server],tools:server.toolDefinitions});const view=f.render({kind:'mcpTool',connectionId:'mcp',mcpTool:'allowed'});assert.match(view.html,/Approved project tool/);assert.doesNotMatch(view.html,/>disabled<|Not enabled/);assert.match(view.html,/Server input schema/);
 change(f,'MCP server','mcp');assert.deepEqual(f.patches.pop(),{connectionId:'mcp',apiAuth:'',credentialId:'',mcpTool:'',mcpArguments:'{}'});
 const reader=workflowEditorFixture({connections:[server],canRun:false});assert.doesNotMatch(reader.render({kind:'mcpTool',connectionId:'mcp'}).html,/Load server tools|Refresh server tools/);assert.equal(reader.queries.find(query=>query.queryKey[0]==='workflow-mcp-tools').enabled,false);
 assert.match(f.render({kind:'mcpTool',connectionId:'mcp',mcpTool:'disabled'}).html,/This tool is no longer enabled/);
});

test('native task editor preserves defaults, source options, dataset identity and environment scope',async()=>{
 const f=workflowEditorFixture({testDataSets:[{id:'data',name:'Case rows'}],testEnvironments:[{id:'environment',name:'QA',base_url:'https://qa.test',variables:[{name:'password',is_secret:true}]}]});
 f.render({kind:'artifactTask',artifactTask:'test-case-generation'});assert.equal(f.control('Test Cases per Story').props.value,'4');assert.equal(f.control('Test Case format').props.value,'gherkin');change(f,'Test Cases per Story','');assert.deepEqual(f.patches.pop(),{maxCasesPerStory:''});
 f.render({kind:'artifactTask',artifactTask:'test-data-generator',testDataSource:'synthetic'});assert.equal(f.queries.some(query=>query.queryKey[0]==='workflow-test-data-sets'),false);
 f.render({kind:'artifactTask',artifactTask:'test-data-generator',testDataSource:'dataset',testDataSetId:'missing'});assert.match(f.control('Test Data Set').props.children.map(child=>typeof child==='object'?child?.props?.children:child).flat().join(' '),/Unavailable Test Data Set/);await f.queries.find(query=>query.queryKey[0]==='workflow-test-data-sets').queryFn({signal:new AbortController().signal});assert.deepEqual(f.calls[0][1],{project_id:'project',app_type_id:'app'});
 const view=f.render({kind:'artifactTask',artifactTask:'automation-engineer',testEnvironmentId:'environment'});assert.match(view.html,/1 variables, including protected values/);assert.equal(f.control('Browser generation').props.value,'read_only');assert.equal(f.control('Readiness handling').props.value,'verify-inputs');change(f,'Test Environment','');assert.deepEqual(f.patches.pop(),{testEnvironmentId:''});
 change(f,'Native task','test-case-generation');assert.equal(f.patches.at(-1).prompt,'');assert.equal(f.patches.at(-1).artifactTask,'test-case-generation');
});

test('manual automation exposes a scoped case picker and live browser verification settings',async()=>{
 const f=workflowEditorFixture({manualCases:[{id:'case',display_id:'TC-21',title:'Search Catalog'}],testDataSets:[{id:'input-set',name:'Reviewed input rows',app_type_id:'app'}]});
 const view=f.render({kind:'artifactTask',artifactTask:'automation-engineer',automationSource:'manual_case',automationBrowserMode:'perform_steps',automationVerificationMode:'verify'});
 assert.match(view.html,/TC-21 · Search Catalog/);
 assert.match(view.html,/expected results, and authored values \(including explicit blanks\)/);
 assert.match(view.html,/If the case already links a set, choose the same one/);
 assert.match(view.html,/Reviewed input rows · application/);
 assert.match(view.html,/Playwright MCP checks locators and performs the authored browser actions/);
 assert.match(view.html,/Update the saved settings before running this node/);
 assert.doesNotMatch(view.html,/Readiness handling/);
 assert.equal(f.control('After generating').props.value,'verify');
 change(f,'Manual Test Case','case');assert.deepEqual(f.patches.pop(),{automationManualCaseId:'case'});
 const query=f.queries.find(query=>query.queryKey[0]==='workflow-manual-test-cases');
 assert.equal(query.enabled,true);
 await query.queryFn({signal:new AbortController().signal});
 assert.deepEqual(f.calls.at(-1)[1],{project_id:'project',app_type_id:'app',search:undefined});
 const dataQuery=f.queries.find(item=>item.queryKey[0]==='workflow-test-data-sets');
 assert.equal(dataQuery.enabled,true);
 await dataQuery.queryFn({signal:new AbortController().signal});
 assert.deepEqual(f.calls.at(-1)[1],{project_id:'project',app_type_id:'app'});
 change(f,'Test Data Set','input-set');assert.deepEqual(f.patches.pop(),{testDataSource:'dataset',testDataSetId:'input-set'});
 f.render({kind:'artifactTask',artifactTask:'automation-engineer',automationSource:'manual_case',testDataSource:'dataset',testDataSetId:'input-set'});
 assert.equal(f.control('Test Data Set').props.value,'input-set');
 change(f,'Test Data Set','');assert.deepEqual(f.patches.pop(),{testDataSource:'synthetic',testDataSetId:''});
});

test('Playwright Test CLI verification requires an interactive Web build with an environment', () => {
 const f = workflowEditorFixture();
 const data = {kind:'artifactTask', artifactTask:'automation-engineer', automationBrowserMode:'perform_steps',
  automationRuntime:'web', testEnvironmentId:'qa', automationVerificationMode:'verify_cli'};
 const cliOption = () => f.control('After generating').props.children.find(option => option.props.value === 'verify_cli');
 const cliView = f.render(data);
 assert.equal(cliOption().props.disabled, false);
 assert.match(cliView.html, /Playwright Test CLI runs the generated browser test in fresh Chromium/);
 assert.match(cliView.html, /uses the case’s data sources and repeats its actions/);
 change(f, 'Test Environment', '');
 assert.deepEqual(f.patches.pop(), {testEnvironmentId:'', automationVerificationMode:'generate_only'});
 change(f, 'Browser generation', 'read_only');
 assert.deepEqual(f.patches.pop(), {automationBrowserMode:'read_only', automationVerificationMode:'generate_only'});
 f.render({...data, automationBrowserMode:'read_only'});
 assert.equal(cliOption().props.disabled, true);
 const recoveryOption = () => f.control('After generating').props.children.find(option => option.props.value === 'verify_repair');
 assert.equal(recoveryOption().props.disabled, true);
 const recoveryView = f.render({ ...data, automationVerificationMode: 'verify_repair' });
 assert.equal(recoveryOption().props.disabled, false);
 assert.match(recoveryView.html, /one correction from the failure snapshot/);
 change(f, 'Test Environment', '');
 assert.deepEqual(f.patches.pop(), { testEnvironmentId: '', automationVerificationMode: 'generate_only' });
});

test('switching Automation Agents preserves the source and hides browser controls for API builds', () => {
 const f = workflowEditorFixture();
 const data = {kind:'artifactTask', artifactTask:'automation-engineer', automationSource:'sprint', automationBrowserMode:'perform_steps'};
 const web = f.render(data);
 assert.match(web.html, /Web Automation Agent/);
 assert.match(web.html, /API Automation Agent/);
 change(f, 'Automation Agent', 'api');
 const patch = f.patches.pop();
 assert.deepEqual(patch, {automationRuntime:'api'});
 const api = f.render({...data, ...patch});
 assert.equal(f.control('Test Case source').props.value, 'sprint');
 assert.doesNotMatch(api.html, /Browser generation|After generating|Inspect the starting page/);
 assert.match(api.html, /Base URL for relative API requests/);
});
