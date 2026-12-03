import { fulfillAutomationFixtureRequest } from './helpers/automationFixtureTransport.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile,writeFile,rm} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';
import {createRequire} from 'node:module';
import {randomUUID} from 'node:crypto';
const require=createRequire(new URL('../../../../testengine/backend/package.json',import.meta.url));
const {chromium}=require('playwright'),expect=require('playwright/test').expect.configure({timeout:15000});
const root=new URL('../../../platform/frontend/',import.meta.url);
const source=await readFile(new URL('../../../testing/test/browser/testCaseDataSets.test.mjs',import.meta.url),'utf8');
let fixture=runInNewContext(source.match(/const fixture\s*=\s*(`[\s\S]*?`);/)[1]);
fixture=fixture.replace("import {TestCasesPage} from '/services/testing/frontend/pages/TestCasesPage';","import {AutomationPage} from '/services/automation/frontend/pages/AutomationPage';import {automationApi} from '/services/automation/frontend/api.client';");
fixture=fixture.replace('element:<TestCasesPage/>','element:<AutomationPage/>').replaceAll('/test-cases?case=case1','/automation?case=case1').replace("path:'/test-cases'","path:'/automation'");
fixture=fixture.replace('const client=new QueryClient',`item.automated='yes';item.automation_status='ready';item.automation_start_url='https://fixture.test';item.suite_ids=['suite-a','suite-b'];item.parameter_values={'t.user':'saved-user'};item.test_data_set_ids=[];item.test_data_sets=[];
const other={...item,id:'case2',display_id:'TC-2',title:'Another automation case',parameter_values:{'t.user':'other-user'}};
steps.splice(0,steps.length,{...steps[0],action:'Sign in @t.user',automation_code:'await page.locator("#user").fill(params["t.user"]);'});
window.recorderCalls={starts:[],finishes:[],caseUpdates:[]};window.recording=false;
automationApi.authoringState=async id=>({case_id:id,state:id==='case1'&&window.recording?'recording':'idle',build:null,recording:id==='case1'&&window.recording?{activity_id:'capture',status:'running'}:null,can_build:!window.recording,can_record:!window.recording});
api.testCases.list=async()=>[item,other];api.testCases.get=async id=>id==='case2'?other:item;
api.testSteps.list=async({test_case_id})=>steps.map(step=>({...step,test_case_id}));
api.testSuites.list=async()=>[{id:'suite-a',app_type_id:'a',name:'Suite A',parameter_values:{'s.region':'A'}},{id:'suite-b',app_type_id:'a',name:'Suite B',parameter_values:{'s.region':'B'}}];
api.testCases.update=async(id,input)=>{window.recorderCalls.caseUpdates.push({id,input});item={...item,...input,revision:item.revision+1};return item;};
api.testCases.startRecorderSession=async(id,input)=>{window.recorderCalls.starts.push({id,input});window.recording=true;return{id:'capture',test_case_id:id,status:'running',recorder_mode:'remote',actions:[{index:1,type:'click',locator:'#open'},{index:2,type:'click',locator:'#extra'}],action_count:2,network:[{index:1,method:'GET',status:200,url:'https://app.example.test/items/'+('long-segment-'.repeat(16)),content_type:'application/vnd.fixture.product-catalog+json'}],network_count:1,transaction_id:'capture-activity'};};
api.testCases.finishRecorderSession=async(id,sessionId,input)=>{
  window.recorderCalls.finishes.push({id,sessionId,input});window.recording=false;
  if(input.included_action_indices?.length===0)return{test_case_id:id,generated_step_count:0,learned_locator_count:0,warnings:[]};
  const caseData=input.case_data||{};
  const parameterValues=caseData.parameter_values ? {...caseData.parameter_values,'t.user':'resolved-recording-user'} : item.parameter_values;
  item={...item,revision:item.revision+1,parameter_values:parameterValues,
    test_data_set_ids:caseData.test_data_set_ids||item.test_data_set_ids,
    test_data_options:{...item.test_data_options,...caseData.test_data_options,private_parameter_names:['r.recorded_secret_1']}};
  steps.splice(0,steps.length,{...steps[0],action:'Record sign in',automation_code:'await page.locator("#password").fill(params["r.recorded_secret_1"]);'});
  return{test_case_id:id,case_data_saved:Boolean(input.case_data),generated_step_count:1,learned_locator_count:0,warnings:[]};
};
api.executions.parameterPlan=async input=>({case_count:input.test_case_ids.length,suite_count:0,expected_instance_count:input.test_case_ids.length,parameters:[],suite_ids:[]});
api.executions.planRevisions=async()=>({case_revisions:[{test_case_id:'case1',revision:item.revision,content_hash:'a'.repeat(64)}]});
const client=new QueryClient`);
fixture=fixture.replace("path:'/test-cases',element:<TestCasesPage/>","path:'/automation',element:<AutomationPage/>").replace("initialEntries:['/test-cases?case=case1']","initialEntries:['/automation?case=case1']");
fixture=fixture.replace("createRoot(document.getElementById('root'))","window.navigateFixture=path=>router.navigate(path);createRoot(document.getElementById('root'))");

test('recording shows full-width steps and network evidence, retains draft inputs, and isolates another case',{timeout:180000},async()=>{
 const name='recording-routes-'+randomUUID(),errors=[];let browser;
 try{
  await writeFile(new URL(name+'.tsx',root),fixture);await writeFile(new URL(name+'.html',root),`<html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module" src="/${name}.tsx"></script></body></html>`);
  browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_EXECUTABLE||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});const page=await browser.newPage({viewport:{width:1440,height:1000}});page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/api/**',async route=>{if (await fulfillAutomationFixtureRequest(page, route)) return;errors.push('Unexpected API request '+route.request().url());return route.abort();});
  await page.goto(`${process.env.VITE_TEST_URL||'http://127.0.0.1:5197'}/${name}.html`,{timeout:60000});
  await page.getByRole('button',{name:'Parameters',exact:true}).click();let dialog=page.getByRole('dialog',{name:'Automation case parameter values'});await dialog.getByRole('button',{name:'Suite B',exact:true}).click();await dialog.getByRole('button',{name:'Close Automation case parameter values',exact:true}).click();
  await page.getByRole('tab',{name:/^Build/}).click();await page.getByRole('button',{name:/^Record & playback/}).click();
  await expect(page.getByRole('button',{name:'Local Browser',exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Remote Browser',exact:true}).click();
  await expect(page.getByRole('button',{name:'Save recording to plan',exact:true})).toBeVisible();
  assert.equal((await page.evaluate(()=>window.recorderCalls.starts))[0].input.test_suite_id,'suite-b');
  await page.getByRole('checkbox',{name:'Include recorded action 2'}).uncheck();
  await expect(page.getByText('1 of 2 included',{exact:true})).toBeVisible();
  const network=page.getByText('Network evidence · 1 call',{exact:true});
  await expect(network).toBeVisible();
  await network.click();
  await expect(page.getByText('GET 200',{exact:true})).toBeVisible();
  for (const width of [1440,390]) {
   await page.setViewportSize({width,height:1000});
   const boxes=await page.locator('.recorder-session-insights').evaluate(workspace=>{
    const rect=element=>{
     const {left,right,top,bottom}=element.getBoundingClientRect();
     return {left,right,top,bottom};
    };
    const [steps, network]=Array.from(workspace.children);
    return {workspace:rect(workspace),steps:rect(steps),network:rect(network),overflow:[...workspace.querySelectorAll('.recorder-insight-list,.recorder-insight-action')].some(element=>element.scrollWidth>element.clientWidth+1)};
   });
   for (const panel of [boxes.steps, boxes.network]) {
    assert.ok(Math.abs(panel.left-boxes.workspace.left)<=1 && Math.abs(panel.right-boxes.workspace.right)<=1, 'Both evidence sections fill the recording workspace.');
   }
   assert.ok(boxes.network.top>boxes.steps.bottom,'Network evidence follows the captured steps.');
   assert.equal(boxes.overflow,false,'Evidence rows keep long values within the workspace.');
  }
  await page.setViewportSize({width:1440,height:1000});
  await page.evaluate(()=>window.navigateFixture('/automation?case=TC-1&tab=build&build_method=record'));
  await expect(page.getByRole('button',{name:'Save recording to plan',exact:true})).toBeVisible();
  await expect(page.getByRole('link',{name:'Return to recording',exact:true})).toHaveCount(0);
  await page.getByRole('button',{name:'Manage recording parameters',exact:true}).click();dialog=page.getByRole('dialog',{name:'Automation case parameter values'});await dialog.getByPlaceholder('Value for @t.user',{exact:true}).fill('unsaved-recording-user');await dialog.getByRole('button',{name:'Close Automation case parameter values',exact:true}).click();
  await page.evaluate(()=>window.navigateFixture('/automation?case=TC-1&tab=steps&build_method=record'));
  const dataSection=page.getByRole('button',{name:/^Data Sets/});
  await expect(dataSection).toBeVisible();
  if(await dataSection.getAttribute('aria-expanded')==='false')await dataSection.click();
  await page.getByRole('button',{name:'Link Existing Data Set',exact:true}).click();
  const dataPicker=page.getByRole('dialog',{name:'Link Existing Data Set'});
  await dataPicker.getByRole('radio',{name:/Checkout data/}).check();
  await dataPicker.getByRole('button',{name:'Link Data Set',exact:true}).click();
  await page.getByRole('checkbox',{name:'Override Shared Sections Test Data',exact:true}).uncheck();
  await expect(page.getByRole('button',{name:'Save data settings',exact:true})).toBeVisible();
  // Reuse the same Detail component across a direct case change before testing
  // the complete Cases unmount/remount route boundary.
  await page.evaluate(()=>window.navigateFixture('/automation?case=case2&tab=build&build_method=record'));
  await expect(page.getByRole('button',{name:'Remote Browser',exact:true})).toBeDisabled();
  await expect(page.getByRole('button',{name:'Save recording to plan',exact:true})).toHaveCount(0);
  await page.getByRole('link',{name:'Return to recording',exact:true}).click();
  await expect(page.getByRole('button',{name:'Save recording to plan',exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Manage recording parameters',exact:true}).click();
  dialog=page.getByRole('dialog',{name:'Automation case parameter values'});
  await expect(dialog.getByRole('button',{name:'Suite B',exact:true})).toHaveClass(/is-selected/);
  await expect(dialog.getByPlaceholder('Value for @t.user',{exact:true})).toHaveValue('unsaved-recording-user');
  await dialog.getByRole('button',{name:'Close Automation case parameter values',exact:true}).click();
  await page.getByRole('button',{name:'Back to automation case tiles',exact:true}).click();await expect(page.getByRole('link',{name:'Return to recording',exact:true})).toBeVisible();
  await page.evaluate(()=>window.navigateFixture('/automation?case=case2&tab=build&build_method=record'));await expect(page.getByRole('button',{name:'Remote Browser',exact:true})).toBeDisabled();await expect(page.getByRole('button',{name:'Save recording to plan',exact:true})).toHaveCount(0);
  await page.getByRole('link',{name:'Return to recording',exact:true}).click();await expect(page.getByRole('button',{name:'Save recording to plan',exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Manage recording parameters',exact:true}).click();dialog=page.getByRole('dialog',{name:'Automation case parameter values'});await expect(dialog.getByRole('button',{name:'Suite B',exact:true})).toHaveClass(/is-selected/);await expect(dialog.getByPlaceholder('Value for @t.user',{exact:true})).toHaveValue('unsaved-recording-user');await dialog.getByRole('button',{name:'Close Automation case parameter values',exact:true}).click();
  await expect(page.getByRole('checkbox',{name:'Include recorded action 2'})).not.toBeChecked();
  await page.getByRole('button',{name:'Save recording to plan',exact:true}).click();await expect.poll(()=>page.evaluate(()=>window.recorderCalls.finishes.length)).toBe(1);const [saved]=await page.evaluate(()=>window.recorderCalls.finishes);assert.equal(saved.id,'case1');assert.deepEqual(saved.input.excluded_action_indices,[2]);
  assert.deepEqual(saved.input.case_data,{
   expected_revision:1,parameter_values:{'t.user':'unsaved-recording-user'},test_data_set_ids:['data'],
   test_data_options:{parameter_overrides:['t.user'],private_parameter_names:[],override_shared_sections:false}
  });
  assert.deepEqual(await page.evaluate(()=>window.recorderCalls.caseUpdates),[],'case data is saved with the recorded plan');
  await expect(page.getByText(/Saved 1 recorded step to Instructions/)).toBeVisible();
  await page.getByRole('button',{name:'Run remote',exact:true}).click();
  const runReview=page.getByRole('dialog',{name:'Ready to execute?'});
  await expect(runReview).toBeVisible();
  await expect(page.getByText('Save the changed data settings and Test Params before running.',{exact:true})).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.getByRole('tab',{name:/^Build/}).click();
  await page.getByRole('button',{name:'Remote Browser',exact:true}).click();
  await page.getByRole('button',{name:'Discard recording',exact:true}).click();
  const discard=page.getByRole('dialog',{name:'Discard recording?'});
  await expect(discard.getByText('Discard the captured actions and keep the saved automation plan.',{exact:true})).toBeVisible();
  await discard.getByRole('button',{name:'Discard recording',exact:true}).click();
  await expect.poll(()=>page.evaluate(()=>window.recorderCalls.finishes.length)).toBe(2);
  const discarded=(await page.evaluate(()=>window.recorderCalls.finishes))[1];
  assert.deepEqual(discarded.input.included_action_indices,[]);
  assert.equal(Object.hasOwn(discarded.input,'parameter_bindings'),false);
  assert.equal(Object.hasOwn(discarded.input,'case_data'),false);
  assert.deepEqual(errors,[]);
 }catch(error){error.message+='\nBrowser errors: '+JSON.stringify(errors);throw error;}
 finally{await browser?.close();await Promise.all([rm(new URL(name+'.tsx',root),{force:true}),rm(new URL(name+'.html',root),{force:true})]);}
});
