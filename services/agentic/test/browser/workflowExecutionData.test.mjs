import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile, unlink } from 'node:fs/promises';
const require=createRequire(new URL('../../../../testengine/backend/package.json',import.meta.url));
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const root=new URL('../../../platform/frontend/',import.meta.url);
const base=(await readFile(new URL('agentWorkspace.test.mjs',import.meta.url),'utf8')).match(/const fixture = `([\s\S]*?)`;\nconst specialists/)[1];
const setup=`
window.enablePreviewFixture();
const savedNodes=['request','records','skipped','large','finish','iterations'].map((id,index)=>({id,type:'agenticStep',position:{x:index*280,y:120},data:{kind:id==='request'?'trigger':id==='finish'?'output':'editFields',label:{request:'Manual request',records:'Read recorded data',skipped:'Skipped node',large:'Large recorded output',finish:'Explicit null output',iterations:'Repeated batch step'}[id]}}));
savedNodes.push({id:'running-automation',type:'agenticStep',position:{x:1680,y:120},data:{kind:'artifactTask',artifactTask:'automation-engineer',label:'Build running automation'}});
savedNodes.push({id:'generator-audit',type:'agenticStep',position:{x:1960,y:120},data:{kind:'artifactTask',artifactTask:'test-case-generation',label:'Generate Test Cases'}});
window.recordedInput={story_id:'recorded-story',enabled:false,count:0,items:[{id:'recorded-item',value:null}]};
window.recordedOutput={status:200,records:[{id:'recorded-item',passed:false}],literal:'<script>window.untrustedExecuted=true</script>'};
window.largeRecordedOutput={start:'RECORDED_START',body:'x'.repeat(120000),end:'RECORDED_END'};
window.ioRun={id:'execution-io-fixture',workflow_id:'saved-workflow',workflow_name:'Recorded data inspection',project_id:'project',app_type_id:'app',execution_mode:'review',trigger_kind:'manual',status:'completed',created_at:'2026-10-27T10:00:00Z',started_at:'2026-10-27T10:00:00Z',completed_at:'2026-10-27T10:01:00Z',input_payload:{sprint_id:'recorded-sprint'},workflow_snapshot:{nodes:savedNodes,edges:savedNodes.slice(1).map((item,index)=>({id:'edge-'+index,source:savedNodes[index].id,target:item.id}))},node_results:savedNodes.map(node=>({node_id:node.id,node_name:node.data.label,node_type:node.data.kind,status:node.id==='skipped'?'skipped':'completed',attempts:node.id==='skipped'?0:1,...(node.id==='records'?{input:{input_mode:'connected_results',request:{sprint_id:'recorded-sprint'},input:window.recordedInput,source_node_ids:['request'],upstream:[{node_id:'request',status:'completed',preview:'recorded upstream preview',truncated:true}],prompt:'Recorded exact prompt'},output:window.recordedOutput}:node.id==='large'?{input:{input:window.recordedInput},output:window.largeRecordedOutput}:node.id==='finish'?{input:null,output:null}:node.id==='request'?{input:{input:{sprint_id:'recorded-sprint'}},output:{sprint_id:'recorded-sprint'}}:{}),logs:[{at:'2026-10-27T10:00:01Z',level:'info',message:'Recorded event for '+node.id}]})),output_payload:{summary:'Saved records available for inspection.'}};
window.iterationInput={enabled:false,count:0,item:null};
window.ioRun.status='running';
Object.assign(window.ioRun.node_results.find(item=>item.node_id==='running-automation'),{status:'running',attempts:1,
 progress:{percent:6,current_case:1,total_cases:1,automation_progress:{total:1,processed:0,active_case_index:0,active_step_order:2,completed_sections:1,total_sections:17,active_message:'Playwright MCP: navigate.'},automation_checkpoint:{source:'PRIVATE_BUILD_CHECKPOINT'}},
 execution_context:{source:'PRIVATE_EXECUTION_CONTEXT'}});
Object.assign(window.ioRun.node_results.find(item=>item.node_id==='generator-audit'),{logs:[],iterations:[
 {batch_index:0,iteration_path:['request',0],input_item_count:1,status:'completed',attempts:1,output:{data:[]},logs:[
 {level:'warning',event:'model_transport_retry',message:'A buffered Test Case design retry was scheduled.'},
 {level:'warning',event:'test_case_generation_incomplete',message:'The model provider timed out during this Story’s Test Case design.'}]}]});
window.recordedNodeFailure={code:'LLM_JSON_INSTRUCTION_REQUIRED',category:'provider_request',message:'The model messages did not include a JSON instruction.',status_code:400,upstream_status_code:400,retryable:false,provider_error:{code:null,type:'invalid_request_error',param:'messages',request_id:'req-workflow-browser-fixture'},origin:{node_id:'iterations',node_name:'Repeated batch step',loop_node_id:'request',batch_index:0,iteration_path:['request',0,'records',1]}};
const repeated=window.ioRun.node_results.find(item=>item.node_id==='iterations');
Object.assign(repeated,{output:{latest:true},input:{input:{current:'latest'}},logs:[{message:'Latest batch event'}],iterations:[
 {batch_index:0,iteration_path:['request',0,'records',1],input_start_index:0,input_item_count:1,status:'failed',attempts:1,input:{input:window.iterationInput},output:null,error:'Batch one validation failed',error_details:window.recordedNodeFailure,logs:[{level:'error',message:'First batch error event'}]},
 {batch_index:1,iteration_path:['request',0,'records',2],input_start_index:1,input_item_count:1,status:'skipped',attempts:0,input:null,skip_reason:'Not selected in batch two',logs:[{level:'info',message:'Second batch skipped event'}]}
]});
const reviewBatch = params.get('reviewBatch');
if (reviewBatch) {
  window.ioRun.status = 'needs_review';
  window.ioRun.node_results.find(item => item.node_id === 'running-automation').status = 'completed';
  window.ioRun.node_results.find(item => item.node_id === 'finish').output = {verification:{status:'needs_input'}};
  if (reviewBatch === 'input') {
    window.ioRun.node_results.find(item => item.node_id === 'finish').output.sprint_coverage = {
      stories_selected:2,stories_processed:2,stories_with_cases:2,cases_generated:4,
      cases_assessed:4,cases_data_ready:3,cases_data_needing_input:1,cases_build_reached:4
    };
    const { error, error_details, ...firstBatch } = repeated.iterations[0];
    repeated.iterations[0] = {
      ...firstBatch,
      status: 'completed',
      output: {verification:{status:'needs_input',required_parameters:['checkout account']}},
    };
  }
}
api.agenticWorkflows.getRun=async()=>structuredClone(window.ioRun);
api.agenticWorkflows.listRuns=async()=>[structuredClone(window.ioRun)];
api.agenticWorkflows.nodeModelCalls=async()=>({items:[],summary:{calls:0},next_cursor:null});
window.refreshExecutionFixture = () => client.invalidateQueries({queryKey:['agentic-workflow-run']});
Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async text=>{window.copiedJson=text;}}});
`;
const fixture=base.replace('function RouteObserver()',setup+'\nfunction RouteObserver()');

test('execution dialog inspects recorded node data and opens review runs on an actionable batch', {timeout:90000}, async()=>{
  const name='workflow-io-'+randomUUID(),html=new URL(name+'.html',root),tsx=new URL(name+'.tsx',root);
  const screenshots='/tmp/hellotest-workflow-execution';let browser,page;
  const errors=[];
  try {
    await mkdir(screenshots,{recursive:true});
    await writeFile(html,`<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module" src="/${name}.tsx"></script></body></html>`);
    await writeFile(tsx,fixture);
    browser=await chromium.launch({headless:true,...(process.env.CHROME_EXECUTABLE?{executablePath:process.env.CHROME_EXECUTABLE}:{})});
    page=await browser.newPage({viewport:{width:1512,height:1050}});page.setDefaultTimeout(15000);page.setDefaultNavigationTimeout(45000);
    page.on('pageerror',error=>errors.push(error.message));
    await page.route('**/api/**',route=>route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({message:'No live requests in execution fixture'})}));
    const executionUrl = `${process.env.VITE_TEST_URL||'http://127.0.0.1:5197'}/${name}.html?route=${encodeURIComponent('/agentic-workflows?view=runs&workflow_run=execution-io-fixture')}`;
    await page.goto(executionUrl);
    const dialog=page.getByRole('dialog',{name:'Workflow execution details',exact:true});await dialog.waitFor();
    const width=(await dialog.boundingBox()).width;assert.ok(width>=1200 && width<=1360,'execution dialog stays comfortably bounded on desktop');
    const select=label=>dialog.locator('.studio-execution-steps button').filter({hasText:label}).click();
    await dialog.getByRole('button',{name:/Build running automation/,pressed:true}).waitFor();
    const liveOutput=dialog.getByRole('region',{name:'Node output',exact:true});
    await dialog.getByText('Agent activity history',{exact:true}).waitFor();
    await liveOutput.getByText('Completed automation code appears here when this case finishes.',{exact:true}).waitFor();
    assert.equal(await liveOutput.getByRole('textbox',{name:'Node output JSON',exact:true}).count(),0,'Active progress cannot become completed automation code');
    assert.doesNotMatch(await liveOutput.innerText(),/Playwright MCP: navigate\.|PRIVATE_BUILD_CHECKPOINT|PRIVATE_EXECUTION_CONTEXT/);
    assert.equal(await dialog.getByRole('button',{name:'Logs',exact:true}).count(),0,'Automation Build keeps its script-only inspector');
    assert.equal(await dialog.getByRole('button',{name:'Model calls',exact:true}).count(),0);
    await select('Generate Test Cases');
    await dialog.getByLabel('Loop batch result',{exact:true}).selectOption('0');
    await dialog.getByRole('button',{name:'Logs',exact:true}).click();
    await dialog.getByText('A buffered Test Case design retry was scheduled.',{exact:true}).waitFor();
    await dialog.getByText('The model provider timed out during this Story’s Test Case design.',{exact:true}).waitFor();
    const modelCalls=dialog.getByRole('button',{name:'Model calls',exact:true});
    assert.equal(await modelCalls.count(),1);
    await modelCalls.click();
    await dialog.getByText(/Model calls show this node across all recorded batches/).waitFor();
    await select('Read recorded data');
    await dialog.getByRole('button',{name:'Output',exact:true}).click();
    const output=page.getByRole('textbox',{name:'Node output JSON',exact:true});
    assert.deepEqual(JSON.parse(await output.inputValue()),await page.evaluate(()=>window.recordedOutput));
    assert.equal(await output.evaluate(element=>element.readOnly),true);
    assert.match(await output.evaluate(element=>getComputedStyle(element).fontFamily),/monospace/);
    await page.screenshot({path:screenshots+'/desktop-execution.png',fullPage:true});
    await output.press('End');await page.keyboard.type('edited');
    assert.deepEqual(JSON.parse(await output.inputValue()),await page.evaluate(()=>window.recordedOutput),'typing cannot change a saved execution record');
    assert.equal(await page.evaluate(()=>Boolean(window.untrustedExecuted)),false);
    await dialog.getByRole('button',{name:'Input',exact:true}).click();
    assert.deepEqual(JSON.parse(await page.getByRole('textbox',{name:'Node input JSON',exact:true}).inputValue()),await page.evaluate(()=>window.recordedInput));
    await page.getByText('Recorded input context and prompt',{exact:true}).click();
    const context=JSON.parse(await page.getByRole('textbox',{name:'Recorded input context JSON',exact:true}).inputValue());
    assert.equal(context.prompt,'Recorded exact prompt');assert.equal(context.upstream[0].truncated,true);
    await dialog.getByRole('button',{name:'Expand node details',exact:true}).click();
    const expanded=page.getByRole('dialog',{name:'Inspect Read recorded data',exact:true});await expanded.waitFor();
    assert.equal(await expanded.locator('.is-two-pane').count(),1);
    assert.equal(await expanded.getByRole('textbox',{name:'Node input JSON',exact:true}).isVisible(),true);
    assert.equal(await expanded.getByRole('textbox',{name:'Node output JSON',exact:true}).isVisible(),true);
    const outputPane=expanded.getByRole('region',{name:'Node output',exact:true});
    await outputPane.getByRole('button',{name:'Wrap lines',exact:true}).click();
    assert.equal(await outputPane.getByRole('textbox').getAttribute('wrap'),'soft');
    assert.equal(await outputPane.getByRole('textbox').evaluate(element=>getComputedStyle(element).resize),'vertical');
    await page.screenshot({path:screenshots+'/desktop-json.png',fullPage:true});
    await page.setViewportSize({width:390,height:900});await page.evaluate(()=>{document.documentElement.dataset.theme='dark';});
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);
    assert.equal(await expanded.evaluate(element=>element.scrollWidth<=element.clientWidth+1),true);
    await outputPane.scrollIntoViewIfNeeded();await page.screenshot({path:screenshots+'/mobile-json.png',fullPage:true});
    await page.keyboard.press('Escape');
    await dialog.getByRole('button',{name:'Output',exact:true}).click();await output.scrollIntoViewIfNeeded();
    assert.equal(await dialog.evaluate(element=>element.scrollWidth<=element.clientWidth+1),true);
    const header=await dialog.locator('.studio-execution > .studio-header').boundingBox();assert.ok(header.y>=0 && header.y<40,'execution header stays visible while inspecting mobile data');
    await page.screenshot({path:screenshots+'/mobile-execution.png',fullPage:true});
    await page.setViewportSize({width:1512,height:1050});
    await select('Skipped node');await dialog.getByRole('button',{name:'Input',exact:true}).click();
    await dialog.getByText('No input was recorded for this step.',{exact:true}).waitFor();
    assert.equal(await dialog.getByRole('textbox',{name:'Node input JSON',exact:true}).count(),0);
    await select('Explicit null output');await dialog.getByRole('button',{name:'Output',exact:true}).click();
    assert.equal(await page.getByRole('textbox',{name:'Node output JSON',exact:true}).inputValue(),'null','null is recorded data rather than an absent result');
    await select('Repeated batch step');
    const batch=dialog.getByLabel('Loop batch result',{exact:true});
    assert.equal(await batch.inputValue(),'latest');
    assert.deepEqual(JSON.parse(await output.inputValue()),{latest:true});
    assert.match(await batch.locator('option').nth(1).textContent(),/batch 1.*batch 2/,'Nested iteration path is readable');
    await batch.selectOption('0');
    assert.equal(await output.inputValue(),'null','Prior batch explicit null output remains null');
    await dialog.getByRole('alert').filter({hasText:'Batch one validation failed'}).waitFor();
    await dialog.getByText('Failure details',{exact:true}).click();
    await dialog.getByText('req-workflow-browser-fixture',{exact:true}).waitFor();
    await dialog.getByText('Automatic retry blocked',{exact:true}).waitFor();
    assert.deepEqual(JSON.parse(await dialog.getByRole('textbox',{name:'Node failure details JSON',exact:true}).inputValue()),await page.evaluate(()=>window.recordedNodeFailure));
    await dialog.getByText('Failure details',{exact:true}).scrollIntoViewIfNeeded();
    await page.screenshot({path:screenshots+'/node-failure-details.png',fullPage:true});
    await dialog.getByRole('button',{name:'Input',exact:true}).click();
    assert.deepEqual(JSON.parse(await dialog.getByRole('textbox',{name:'Node input JSON',exact:true}).inputValue()),{enabled:false,count:0,item:null});
    await dialog.getByRole('button',{name:'Copy input JSON',exact:true}).click();
    assert.deepEqual(JSON.parse(await page.evaluate(()=>window.copiedJson)),{enabled:false,count:0,item:null},'Copy uses the selected prior snapshot');
    await dialog.getByRole('button',{name:'Logs',exact:true}).click();
    await dialog.getByText('First batch error event',{exact:true}).waitFor();
    assert.equal(await dialog.getByText('Latest batch event',{exact:true}).count(),0);
    await batch.selectOption('1');
    await dialog.getByRole('button',{name:'Input',exact:true}).click();
    assert.equal(await dialog.getByRole('textbox',{name:'Node input JSON',exact:true}).inputValue(),'null');
    await dialog.getByRole('button',{name:'Output',exact:true}).click();
    await dialog.getByText('Not selected in batch two',{exact:true}).waitFor();
    assert.equal(await dialog.getByText('Failure details',{exact:true}).count(),0,'A skipped batch cannot inherit the earlier failure details');
    assert.equal(await output.count(),0,'Missing skipped output must never fall back to latest output');
    await page.screenshot({path:screenshots+'/iteration-selection.png',fullPage:true});
    await batch.selectOption('latest');
    assert.deepEqual(JSON.parse(await output.inputValue()),{latest:true});
    await select('Large recorded output');
    assert.equal((await output.inputValue()).length,100000,'large JSON editor renders bounded character pages');
    await dialog.getByRole('button',{name:'Next JSON page',exact:true}).click();assert.match(await output.inputValue(),/RECORDED_END/);
    await dialog.getByRole('button',{name:'Copy output JSON',exact:true}).click();
    assert.deepEqual(await page.evaluate(()=>JSON.parse(window.copiedJson)),await page.evaluate(()=>window.largeRecordedOutput),'copy includes the entire actual recorded value');
    await dialog.getByRole('button',{name:'Execution log',exact:true}).click();
    await dialog.getByRole('group',{name:'Execution log format',exact:true}).getByRole('button',{name:'JSON',exact:true}).click();
    const publicLogs = JSON.parse(await page.getByRole('textbox',{name:'Execution log JSON',exact:true}).inputValue());
    assert.equal(publicLogs.length,6);
    assert.doesNotMatch(JSON.stringify(publicLogs),/Recorded event for running-automation/,'Automation generation exposes its bounded progress instead of raw build logs');

    await page.goto(executionUrl + '&reviewBatch=failure');
    const repeatedStep = dialog.getByRole('button',{name:/Repeated batch step/});
    await repeatedStep.and(dialog.getByRole('button',{pressed:true})).waitFor();
    assert.equal(await batch.inputValue(),'0','Review opens on the recorded failure even when the latest batch passed');
    await dialog.getByRole('alert').filter({hasText:'Batch one validation failed'}).waitFor();

    await batch.selectOption('latest');
    await page.evaluate(async () => {
      window.ioRun.node_results.find(item => item.node_id === 'iterations').output = {latest:'refreshed'};
      await window.refreshExecutionFixture();
    });
    await dialog.getByRole('button',{name:'Review summary',exact:true}).click();
    await dialog.getByRole('button',{name:'Steps & data',exact:true}).click();
    assert.equal(await batch.inputValue(),'latest','An explicit batch selection survives refresh and switching views');
    assert.deepEqual(JSON.parse(await output.inputValue()),{latest:'refreshed'});
    await select('Read recorded data');
    assert.deepEqual(JSON.parse(await output.inputValue()),await page.evaluate(()=>window.recordedOutput),'A manual step selection replaces automatic review focus');

    await page.goto(executionUrl + '&reviewBatch=input');
    await repeatedStep.and(dialog.getByRole('button',{pressed:true})).waitFor();
    assert.equal(await batch.inputValue(),'0','Review opens the earlier batch that needs input instead of its aggregate');
    assert.match(await batch.locator('option:checked').textContent(),/needs input/);
    assert.deepEqual(JSON.parse(await output.inputValue()),{verification:{status:'needs_input',required_parameters:['checkout account']}});
    await select('Explicit null output');
    const coverage = dialog.getByRole('region',{name:'Sprint coverage'});
    await coverage.getByText(/2 of 2 Stories processed/).waitFor();
    assert.match(await coverage.innerText(),/4 cases generated.*3 with data ready.*1 need data input.*4 reached Automation Build/);
    assert.deepEqual(errors,[]);
  } catch(error) {
    if(page){await page.screenshot({path:screenshots+'/failure.png',fullPage:true}).catch(()=>{});await writeFile(screenshots+'/failure.txt',[...errors,await page.locator('body').innerText().catch(()=>'')].join('\n'));}
    throw error;
  } finally {await browser?.close();await Promise.allSettled([unlink(html),unlink(tsx)]);}
});
