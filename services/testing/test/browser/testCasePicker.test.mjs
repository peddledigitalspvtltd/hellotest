// Actual picker and DesignPage with isolated API responses; no backend writes.
import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile, unlink } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { assertCountSegments } from '../../../platform/frontend/test/browser/metricStatusBarAssertions.mjs';
const require = createRequire(new URL('../../../../testengine/backend/package.json', import.meta.url));
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const root = new URL('../../../platform/frontend/', import.meta.url);

const fixture = `
import React, {useState} from 'react';
import {createRoot} from 'react-dom/client';
import {createMemoryRouter,RouterProvider} from 'react-router-dom';
import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
import {AuthProvider} from '/src/auth/AuthContext';
import {LocalizationProvider} from '/src/context/LocalizationContext';
import {TestCasePicker} from '/services/testing/frontend/components/TestCasePicker';
import {SuiteScopePicker} from '/services/testing/frontend/components/SuiteCasePicker';
import {DesignPage} from '/services/testing/frontend/pages/DesignPage';
import {api,sessionStorage} from '/src/lib/api';
import {setCurrentScope} from '/src/platform/hooks/useCurrentProject';
import '/src/styles.css';
import '/src/dark-theme.css';
import '/src/modal-system.css';
import '/src/workspace-layout.css';
import '/src/catalog-list.css';
import '@fontsource/inter/400.css';
import '@fontsource/inter/600.css';
const session={token:'picker-fixture',user:{id:'reviewer',name:'Reviewer',email:'reviewer@example.test',role:'admin'}};
sessionStorage.write(session);setCurrentScope('picker-project','picker-app');
window.calls={all:[],pages:[],suiteFilters:[],create:[],assign:[],runs:[]};
window.holdFirst=true;window.holdNext=true;window.failNext=false;window.failSearch=false;
window.holdRunScope=new URLSearchParams(location.search).get('mode')==='design-run';
function stub(object,prefix=''){for(const[key,value]of Object.entries(object)){const path=prefix?prefix+'.'+key:key;if(typeof value==='function')object[key]=async(...args)=>{window.calls.all.push({path,args});return[]};else if(value&&typeof value==='object')stub(value,path)}}
stub(api);
api.auth.session=async()=>session;
api.settings.getLocalization=async()=>({strings:{}});
api.settings.getWorkspacePreferences=async()=>({preferences:{}});
api.featureFlags.snapshot=async()=>({flags:new Proxy({'hellotest.manual.test_data':false},{get:(target,key)=>key in target?target[key]:true})});
api.metadata.domain=async()=>({test_cases:{default_status:'draft',statuses:[{value:'draft',label:'Draft'},{value:'ready',label:'Ready'}]},jira:{sprints:[],versions:[]}});
api.projects.list=async()=>[{id:'picker-project',name:'Picker project'}];
api.appTypes.list=async()=>[{id:'picker-app',project_id:'picker-project',name:'Web'}];
api.testCaseModules.list=async(input)=>{window.calls.all.push({path:'testCaseModules.list',args:[input]});return[{id:'module-remote',name:'Remote module',display_id:'MOD-60'}]};
const cases=Array.from({length:60},(_,i)=>({id:'case-'+(i+1),display_id:'TC-'+(i+1),title:i===59?'Remote boundary case':'Checkout case '+String(i+1).padStart(2,'0'),description:'Reusable checkout verification '+(i+1),app_type_id:'picker-app',suite_id:'suite-existing',suite_ids:['suite-existing'],labels:['regression'],module_ids:i===59?['module-remote']:[],requirement_ids:[],automated:'no',status:i===59?'ready':'draft',priority:3,step_count:2}));
if(window.holdRunScope)cases.forEach(item=>item.requirement_ids=['story-suite']);
api.requirementReleases.list=async()=>[{id:'release-planned',name:'Planned release',fix_version:'2026.10',requirement_ids:['story-suite']},{id:'release-typed',name:'Release chosen by tester',fix_version:'typed-release',requirement_ids:[]}];
api.requirementIterations.list=async()=>[{id:'sprint-planned',name:'Planned sprint',jira_sprint_name:'Sprint planned',state:'active',requirement_ids:['story-suite']}];
api.requirements.get=async(id,input)=>{window.calls.all.push({path:'requirements.get',args:[id,input]});return{id,project_id:'picker-project',title:'Suite story',fix_version:'2026.10',iteration_id:'sprint-planned'}};
api.executions.create=async(input)=>{window.calls.runs.push(input);return{id:'run-new'}};
const suites=[{id:'suite-existing',display_id:'SUITE-1',app_type_id:'picker-app',name:'Checkout regression',description:'Complete suite metrics',parent_id:null,labels:['regression'],test_case_count:60,total_step_count:120,automated_case_count:45,story_linked_case_count:30,revision:1},{id:'suite-empty',display_id:'SUITE-2',app_type_id:'picker-app',name:'Empty suite',parent_id:null,labels:[],test_case_count:0,total_step_count:0,automated_case_count:0,story_linked_case_count:0,revision:1}];
api.testSuites.list=async(input)=>{window.calls.suiteFilters.push(structuredClone(input));if(input.case_search||input.module_id||input.label){if(window.holdSuiteFilters)await window.suiteFilterReady;if(window.failSuiteFilters){window.failSuiteFilters=false;throw new Error('Suite search temporarily unavailable')};return[suites[0]];}return suites;};
api.testSuites.create=async(input)=>{window.calls.create.push(input);return{id:'suite-new'}};
api.testSuites.assignTestCases=async(...args)=>{window.calls.assign.push(args);return{updated:true,revision:2}};
api.suiteTestCases.list=async()=>cases.map((item,i)=>({id:'mapping-'+i,test_case_id:item.id,suite_id:'suite-existing',sort_order:i}));
api.testCases.listPage=async(input,{signal}={})=>{
 window.calls.pages.push(structuredClone(input));
 if(input.suite_ids&&window.holdRunScope)await new Promise((resolve,reject)=>{window.releaseRunScope=resolve;signal?.addEventListener('abort',()=>reject(new DOMException('Aborted','AbortError')),{once:true})});
 if(input.suite_ids&&window.failRunScope){window.failRunScope=false;throw new Error('Scope temporarily unavailable')};
 if(input.ids&&window.failLookupCursor){window.failLookupCursor=false;return{items:[],next_cursor:null,is_last:false}};
 if(!input.ids&&!input.suite_ids&&input.projection==='picker'){
  if(window.failSearch&&input.search==='retry'){window.failSearch=false;throw new Error('Search temporarily unavailable')}
  if(input.cursor&&window.failNext){window.failNext=false;throw new Error('Next page unavailable')}
  if(!input.cursor&&!input.search&&window.holdFirst)await new Promise((resolve,reject)=>{window.releaseFirst=resolve;signal?.addEventListener('abort',()=>reject(new DOMException('Aborted','AbortError')),{once:true})});
  if(input.cursor&&window.holdNext)await new Promise((resolve,reject)=>{window.releaseNext=resolve;signal?.addEventListener('abort',()=>reject(new DOMException('Aborted','AbortError')),{once:true})});
 }
 await new Promise(resolve=>setTimeout(resolve,25));
 let matching=cases.filter(item=>(!input.ids||input.ids.split(',').includes(item.id))&&(!input.search||input.search==='retry'||[item.title,item.display_id].join(' ').toLowerCase().includes(input.search.toLowerCase()))&&(!input.module_id||item.module_ids.includes(input.module_id))&&(!input.unassigned_module||!item.module_ids.length)&&(!input.status||item.status===input.status));
 const offset=Number(input.cursor||0),items=matching.slice(offset,offset+input.page_size),next=offset+items.length;
 return{items,next_cursor:next<matching.length?String(next):null,is_last:next>=matching.length};
};
api.testCases.listPicker=(input,options)=>api.testCases.listPage({...input,projection:'picker'},options);
const client=new QueryClient({defaultOptions:{queries:{retry:false}}});
function PickerFixture(){const[ids,setIds]=useState(['case-60']);const[suiteIds,setSuiteIds]=useState(['suite-empty']);window.selected=ids;window.selectedSuites=suiteIds;window.fixtureSetIds=setIds;return <main style={{maxWidth:780,margin:'24px auto',padding:16}}><h1>Choose reusable coverage</h1><TestCasePicker projectId='picker-project' appTypeId='picker-app' selectedIds={ids} onChange={(next,items)=>{window.lastChanged={ids:next,items};setIds(next)}} allowReorder onItemsResolved={items=>window.resolved=items}/><div style={{marginTop:30}}><SuiteScopePicker projectId='picker-project' appTypeId='picker-app' suites={suites} selectedSuiteIds={suiteIds} onChange={setSuiteIds} emptyMessage='No matching suites'/></div></main>}
const mode=new URLSearchParams(location.search).get('mode');
const router=createMemoryRouter([{path:'/',element:mode?.startsWith('design')?<DesignPage/>:<PickerFixture/>},{path:'/executions',element:<h1>Created run</h1>}],{initialEntries:['/']});
createRoot(document.getElementById('root')).render(<QueryClientProvider client={client}><AuthProvider><LocalizationProvider userId='reviewer'><RouterProvider router={router}/></LocalizationProvider></AuthProvider></QueryClientProvider>);
`;

test('Suite and nested case tile bars show coverage and finalized outcome counts', {timeout:60000}, async()=>{
  const name='suite-case-progress-'+randomUUID(),html=new URL(name+'.html',root),tsx=new URL(name+'.tsx',root);let browser;
  const progressFixture=fixture.replace('const client=new QueryClient', `
  localStorage.setItem('hellotest.default_catalog_view_mode','tile');window.holdFirst=false;window.holdNext=false;
  suites.push({id:'suite-active',display_id:'SUITE-3',app_type_id:'picker-app',name:'Activity only suite',test_case_count:1,labels:[],revision:1});
  api.executionResults.list=async()=>[
    ...['passed','passed','failed','blocked','running'].map((status,index)=>({id:'outcome-'+index,execution_id:'run-'+index,test_case_id:'case-1',suite_id:'suite-existing',status,created_at:'2026-09-15T10:0'+index+':00Z'})),
    {id:'outcome-pending',execution_id:'run-pending',test_case_id:'case-pending',suite_id:'suite-active',status:'pending',created_at:'2026-09-15T11:00:00Z'}
  ];
  const client=new QueryClient`);
  try{
    await writeFile(html,`<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module" src="/${name}.tsx"></script></body></html>`);
    await writeFile(tsx,progressFixture);
    browser=await chromium.launch({headless:true,...(process.env.CHROME_EXECUTABLE?{executablePath:process.env.CHROME_EXECUTABLE}:{})});
    const page=await browser.newPage({viewport:{width:1440,height:1000},reducedMotion:'reduce'});page.setDefaultTimeout(15000);
    const errors=[];page.on('pageerror',error=>errors.push(error.message));
    await page.route('**/api/**',route=>{errors.push('Unexpected live API request');return route.abort()});
    await page.goto(`${process.env.VITE_TEST_URL||'http://127.0.0.1:5189'}/${name}.html?mode=design`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    const suite=page.locator('.test-suite-card').filter({hasText:'Checkout regression'});
    const coverage=suite.locator('.tile-card-progress').filter({hasText:'Story Coverage'});
    await assertCountSegments(coverage.locator('.metric-status-bar'),60,[
      {key:'covered',label:'Story-linked cases',count:30,color:'rgb(133, 184, 255)'},
      {key:'uncovered',label:'Cases without stories',count:30,color:'rgb(179, 185, 196)'}
    ]);
    const stability=suite.locator('.tile-card-progress').filter({hasText:'Suite Stability'});
    await assertCountSegments(stability.locator('.metric-status-bar'),4,[
      {key:'passed',label:'Passed',count:2},{key:'failed',label:'Failed',count:1},{key:'blocked',label:'Blocked',count:1}
    ]);
    assert.equal(await stability.locator('.tile-card-progress-head strong').innerText(),'50%');
    assert.equal(await stability.locator('.metric-status-segment.is-running').count(),0,'Suite stability retains its finalized-run denominator');
    const empty=page.locator('.test-suite-card').filter({hasText:'Empty suite'});
    assert.equal(await empty.locator('.metric-status-segment').count(),0);
    assert.match(await empty.innerText(),/No cases/);assert.match(await empty.innerText(),/No runs/);
    const activityOnly = page.locator('.test-suite-card').filter({ hasText: 'Activity only suite' });
    assert.match(await activityOnly.innerText(), /No finalized runs/i);
    await suite.locator('.tile-card-open-button').click();
    await page.getByRole('button',{name:'Expand Unassigned module',exact:true}).click();
    const nested=page.locator('.suite-case-workspace-card').filter({hasText:'Checkout case 01'});
    await nested.waitFor();
    const caseStability=nested.locator('.tile-card-progress').filter({hasText:'Stability'});
    await assertCountSegments(caseStability.locator('.metric-status-bar'),5,[
      {key:'passed',label:'Passed',count:2},{key:'failed',label:'Failed',count:1},
      {key:'blocked',label:'Blocked',count:1},{key:'running',label:'Running',count:1}
    ]);
    assert.equal(await caseStability.locator('.tile-card-progress-head strong').innerText(),'40%');
    const readiness=nested.locator('.tile-card-progress').filter({hasText:'Automation Readiness'});
    assert.ok((await readiness.locator('.metric-status-segment').evaluateAll(nodes=>nodes.map(node=>node.title))).every(title=>/%$/.test(title)));
    assert.deepEqual(errors,[]);
  }catch(error){
    const page=browser?.contexts()[0]?.pages()[0];
    if(page){await writeFile('/tmp/suite-tile-progress-failure.html',await page.content());console.error(await page.locator('body').innerText());}
    throw error;
  }finally{await browser?.close();await Promise.allSettled([unlink(html),unlink(tsx)])}
});

test('Shared picker pages, searches, hydrates exact selections, reorders and retries without blocking Create Suite', {timeout:120000}, async()=>{
  const name='test-case-picker-'+randomUUID(),html=new URL(name+'.html',root),tsx=new URL(name+'.tsx',root);
  const artifacts=process.env.BROWSER_SCREENSHOT_DIR||'/tmp/qaira-test-case-picker';
  let browser;
  try {
    await writeFile(html,`<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module" src="/${name}.tsx"></script></body></html>`);
    await writeFile(tsx,fixture);await mkdir(artifacts,{recursive:true});
    browser=await chromium.launch({headless:true,...(process.env.CHROME_EXECUTABLE?{executablePath:process.env.CHROME_EXECUTABLE}:{})});
    const context=await browser.newContext({viewport:{width:1440,height:1000},reducedMotion:'reduce'});
    const unexpected=[];await context.route('**/api/**',route=>{unexpected.push(route.request().url());return route.fulfill({status:500,contentType:'application/json',body:'{}'})});
    const page=await context.newPage(),errors=[];page.on('pageerror',error=>errors.push(error.message));page.setDefaultTimeout(10000);
    const base=`${process.env.VITE_TEST_URL||'http://127.0.0.1:5186'}/${name}.html`;
    await page.goto(base);
    await page.getByText('Loading test cases…',{exact:true}).waitFor();
    await page.getByRole('button',{name:'Remove Remote boundary case',exact:true}).waitFor();
    assert.equal(await page.locator('.screen-loading-overlay').count(),0);
    assert.deepEqual(await page.evaluate(()=>window.selected),['case-60']);
    const initialCalls=await page.evaluate(()=>window.calls.pages);
    assert.equal(initialCalls.filter(input=>input.ids).length,1);
    assert.equal(initialCalls.find(input=>input.ids).ids,'case-60');
    await page.evaluate(()=>{window.holdFirst=false;window.releaseFirst()});
    await page.waitForFunction(()=>document.querySelectorAll('.test-case-picker-row').length===25);
    await page.waitForTimeout(180);
    assert.equal(await page.evaluate(()=>window.calls.pages.filter(input=>!input.ids).length),1,'First page never drains catalog automatically');
    assert.equal(await page.getByRole('button',{name:/load more/i}).count(),0);
    await page.locator('.test-case-picker-row').first().getByRole('checkbox').check();
    assert.deepEqual(await page.evaluate(()=>window.lastChanged.ids),['case-60','case-1']);
    assert.deepEqual(await page.evaluate(()=>window.lastChanged.items.map(item=>item.id)),['case-60','case-1'],'Selection callback immediately receives newly selected metadata');
    await page.getByRole('button',{name:'Move Checkout case 01 up'}).click();
    assert.deepEqual(await page.evaluate(()=>window.selected),['case-1','case-60']);
    const scroll=page.locator('.test-case-picker-results');
    await scroll.evaluate(node=>node.scrollTop=node.scrollHeight-node.clientHeight);
    await page.waitForFunction(()=>typeof window.releaseNext==='function');
    assert.equal(await page.locator('.test-case-picker-row').count(),25);
    assert.equal(await page.locator('.screen-loading-overlay').count(),0);
    const before=await scroll.evaluate(node=>node.scrollTop);
    await page.screenshot({path:artifacts+'/picker-next-page-pending.png'});
    await page.evaluate(()=>{window.holdNext=false;window.releaseNext()});
    await page.waitForFunction(()=>document.querySelectorAll('.test-case-picker-row').length===50);
    assert.ok(Math.abs((await scroll.evaluate(node=>node.scrollTop))-before)<=1,'Append retains scroll position');
    await page.locator('.test-case-picker-row').nth(25).getByRole('checkbox').check();
    assert.deepEqual(await page.evaluate(()=>window.selected),['case-1','case-60','case-26']);
    const search=page.getByRole('searchbox',{name:'Search test cases',exact:true});
    await search.fill('remote');
    await page.waitForFunction(()=>document.querySelectorAll('.test-case-picker-row').length===1);
    assert.deepEqual(await page.evaluate(()=>window.selected),['case-1','case-60','case-26']);
    assert.equal(await page.locator('.test-case-picker-row').getByRole('checkbox').isChecked(),true);
    const searched=await page.evaluate(()=>window.calls.pages.at(-1));
    assert.equal(searched.search,'remote');assert.equal(searched.cursor,undefined);assert.equal(searched.page_size,25);assert.equal(searched.include_total,false);assert.equal(searched.projection,'picker');
    await page.screenshot({path:artifacts+'/picker-selection-search.png'});
    await page.evaluate(()=>window.failSearch=true);await search.fill('retry');
    await page.getByRole('button',{name:'Retry test cases',exact:true}).waitFor();
    assert.deepEqual(await page.evaluate(()=>window.selected),['case-1','case-60','case-26'],'Failed search preserves all selected IDs');
    await page.getByRole('button',{name:'Retry test cases',exact:true}).click();
    await page.waitForFunction(()=>document.querySelectorAll('.test-case-picker-row').length===25);
    await page.evaluate(()=>window.failNext=true);await scroll.evaluate(node=>node.scrollTop=node.scrollHeight-node.clientHeight);
    await page.getByRole('button',{name:'Retry',exact:true}).waitFor();
    assert.equal(await page.locator('.test-case-picker-row').count(),25);
    await page.getByRole('button',{name:'Retry',exact:true}).click();
    await page.waitForFunction(()=>document.querySelectorAll('.test-case-picker-row').length===50);
    await page.locator('.test-case-picker-filters summary').click();
    await page.getByRole('combobox',{name:'Filter test cases by module'}).selectOption('module-remote');
    await page.waitForFunction(()=>document.querySelectorAll('.test-case-picker-row').length===1);
    assert.equal(await page.evaluate(()=>window.calls.pages.at(-1).module_id),'module-remote');
    assert.equal(await page.evaluate(()=>window.calls.pages.at(-1).cursor),undefined);
    const scopePicker=page.locator('.suite-scope-server-picker');
    assert.equal(await scopePicker.locator('details').count(),0,'Linked-case filters share the existing suite popup');
    assert.equal(await scopePicker.getByText('Filter by linked test cases',{exact:true}).count(),0);
    await scopePicker.locator('.suite-case-picker-option').filter({hasText:'Checkout regression'}).getByRole('checkbox').check();
    await scopePicker.getByRole('button',{name:'Move Checkout regression up',exact:true}).click();
    const selectedSuiteOrder=['suite-existing','suite-empty'];
    assert.deepEqual(await page.evaluate(()=>window.selectedSuites),selectedSuiteOrder);
    await scopePicker.getByRole('button',{name:'Open filters',exact:true}).click();
    const scopeFilters=page.getByRole('dialog',{name:'Filter suites',exact:true});
    const linkedSearch=scopeFilters.getByRole('searchbox',{name:'Search linked test cases and metadata',exact:true});
    const linkedModule=scopeFilters.getByRole('combobox',{name:'Filter suites by module',exact:true});
    const linkedLabel=scopeFilters.getByRole('textbox',{name:'Filter suites by label',exact:true});
    await page.evaluate(()=>{window.holdSuiteFilters=true;window.suiteFilterReady=new Promise(resolve=>{window.releaseSuiteFilters=resolve})});
    await linkedSearch.fill('remote');
    await page.waitForFunction(()=>window.calls.suiteFilters.some(input=>input.case_search==='remote'));
    assert.equal(await linkedSearch.isEnabled(),true,'A pending request never disables the filter popup');
    await linkedModule.selectOption('module-remote');
    await linkedLabel.fill('regression');
    await page.waitForFunction(()=>window.calls.suiteFilters.some(input=>input.case_search==='remote'&&input.module_id==='module-remote'&&input.label==='regression'));
    const linkedQuery=await page.evaluate(()=>window.calls.suiteFilters.at(-1));
    assert.equal(linkedQuery.project_id,'picker-project');assert.equal(linkedQuery.app_type_id,'picker-app');assert.equal(linkedQuery.projection,'picker');
    await scopeFilters.getByRole('button',{name:'Clear filters',exact:true}).click();
    assert.equal(await linkedSearch.inputValue(),'');assert.equal(await linkedModule.inputValue(),'');assert.equal(await linkedLabel.inputValue(),'');
    assert.equal(await scopePicker.locator('.suite-case-picker-option').count(),2,'Clear immediately restores suites while old requests remain pending');
    assert.deepEqual(await page.evaluate(()=>window.selectedSuites),selectedSuiteOrder,'Clearing server filters preserves selection and order');
    await page.evaluate(()=>{window.holdSuiteFilters=false;window.releaseSuiteFilters()});
    await page.evaluate(()=>window.failSuiteFilters=true);
    await linkedSearch.fill('retry');
    await scopePicker.getByRole('button',{name:'Retry suite filters',exact:true}).waitFor();
    await page.keyboard.press('Escape');await scopeFilters.waitFor({state:'hidden'});
    await scopePicker.getByRole('button',{name:'Retry suite filters',exact:true}).click();
    await page.waitForFunction(()=>document.querySelectorAll('.suite-case-picker-option').length===1);
    assert.match(await scopePicker.locator('.suite-scope-picker-summary').innerText(),/2 suites selected/,'Selected suites outside search still count');
    assert.deepEqual(await page.evaluate(()=>window.selectedSuites),selectedSuiteOrder,'Failed and retried filters preserve selection order');
    if(!await scopeFilters.isVisible())await scopePicker.getByRole('button',{name:/^Open filters/}).click();
    await scopeFilters.getByRole('button',{name:'Clear filters',exact:true}).click();
    await page.keyboard.press('Escape');await scopeFilters.waitFor({state:'hidden'});
    assert.equal(await scopePicker.locator('.suite-case-picker-option').count(),2);
    assert.deepEqual(await scopePicker.locator('.suite-case-picker-option strong').allTextContents(),['Checkout regression','Empty suite']);
    await page.setViewportSize({width:390,height:844});await search.scrollIntoViewIfNeeded();
    await page.screenshot({path:artifacts+'/picker-mobile.png'});
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>window.innerWidth+1),false,'Picker has no horizontal mobile overflow');
    await page.evaluate(()=>{window.failLookupCursor=true;window.fixtureSetIds(['case-59'])});
    await page.getByRole('button',{name:'Retry selected cases'}).waitFor();
    assert.deepEqual(await page.evaluate(()=>window.selected),['case-59'],'Malformed lookup continuation keeps unresolved selected IDs');
    await page.getByRole('button',{name:'Retry selected cases'}).click();
    await page.getByRole('button',{name:'Remove Checkout case 59'}).waitFor();
    await page.getByRole('combobox',{name:'Filter test cases by module'}).selectOption('__unassigned__');
    await page.waitForFunction(()=>window.calls.pages.at(-1).unassigned_module===true&&document.querySelectorAll('.test-case-picker-row').length===25);
    assert.equal(await page.evaluate(()=>window.calls.pages.at(-1).module_id),undefined);

    await page.setViewportSize({width:1440,height:1000});await page.goto(base+'?mode=design');
    await page.getByRole('button',{name:'Create Suite',exact:true}).waitFor();
    assert.equal(await page.evaluate(()=>window.calls.pages.length),0,'Suite browse metrics do not hydrate any test-case catalog');
    const metrics=page.getByLabel('Checkout regression metrics');
    assert.match(await metrics.innerText(),/60/);assert.match(await metrics.innerText(),/120/);assert.match(await metrics.innerText(),/75%/);
    await page.getByRole('button',{name:'Create Suite',exact:true}).click();
    const dialog=page.getByRole('dialog',{name:'Create Suite'});await dialog.waitFor();
    const suitePicker=dialog.locator('.test-case-picker--inline');
    await suitePicker.getByText('Test Case Selection',{exact:true}).waitFor();
    assert.equal(await suitePicker.locator('details').count(),0,'Suite uses a single selection list without separate filter or selected-case disclosures');
    await dialog.getByRole('textbox',{name:'Suite name'}).fill('Fast reusable suite');
    assert.equal(await dialog.getByRole('button',{name:'Create Suite',exact:true}).isEnabled(),true,'Form is usable while first picker page remains pending');
    assert.equal(await page.locator('.screen-loading-overlay').count(),0);
    assert.equal(await page.evaluate(()=>window.calls.pages.length),1);
    assert.equal(await page.evaluate(()=>window.calls.pages[0].projection),'picker');
    assert.equal(await page.evaluate(()=>window.calls.all.some(call=>/^(testCases|testSteps|sharedStepGroups|requirements|projectMembers)\\.list$/.test(call.path))),false,'Create does not fan out to detailed supporting catalogs');
    await page.screenshot({path:artifacts+'/create-suite-first-page-pending.png'});
    await page.evaluate(()=>{window.holdFirst=false;window.releaseFirst()});
    await page.waitForFunction(()=>document.querySelectorAll('.test-case-picker-row').length===25);
    await suitePicker.getByRole('button',{name:'Select all visible Test Cases',exact:true}).click();
    assert.equal(await suitePicker.locator('.test-case-picker-row.is-selected').count(),25,'Select all adds only currently visible cases');
    await page.emulateMedia({reducedMotion:'no-preference'});
    await page.setViewportSize({width:1280,height:800});
    // Enabling motion restarts the dialog's entrance animation. Establish the
    // baseline after it finishes so this measures reorder/focus movement only.
    await dialog.evaluate(node=>Promise.all(node.getAnimations().map(animation=>animation.finished.catch(()=>{}))));
    const suiteFrame=await dialog.boundingBox();
    const suiteMovement=dialog.evaluate(node=>new Promise(resolve=>{
      const samples=[],started=performance.now();
      const frame=()=>{
        const bounds=node.getBoundingClientRect(),header=node.querySelector('.suite-create-header').getBoundingClientRect();
        samples.push({top:bounds.top,bottom:bounds.bottom,scroll:node.scrollTop,headerTop:header.top});
        if(performance.now()-started<800)requestAnimationFrame(frame);else resolve(samples);
      };frame();
    }));
    await suitePicker.getByRole('button',{name:'Move Checkout case 20 down',exact:true}).click();
    for(const sample of await suiteMovement){
      assert.ok(Math.abs(sample.top-suiteFrame.y)<1,`Suite frame stays fixed while navigating lower rows (baseline ${JSON.stringify(suiteFrame)}, sample ${JSON.stringify(sample)})`);
      assert.equal(sample.scroll,0,'Suite frame does not scroll when a lower arrow receives focus');
      assert.ok(sample.headerTop>=sample.top&&sample.bottom<=800,'Suite title remains visible within the viewport');
    }
    assert.equal(await suitePicker.getByRole('button',{name:'Move Checkout case 20 down',exact:true}).evaluate(node=>node===document.activeElement),true,'Reordering retains focus on the selected case arrow');
    await page.setViewportSize({width:1440,height:1000});
    await suitePicker.getByRole('button',{name:'Clear',exact:true}).click();
    assert.equal(await suitePicker.locator('.test-case-picker-row.is-selected').count(),0);
    await suitePicker.getByRole('checkbox',{name:'Add TC-1 to the new suite',exact:true}).check();
    await suitePicker.locator('.test-case-picker-results').evaluate(node=>node.scrollTop=node.scrollHeight-node.clientHeight);
    await page.waitForFunction(()=>typeof window.releaseNext==='function');
    assert.equal(await suitePicker.locator('.test-case-picker-row').count(),25,'Scrolling requests one continuation without draining the catalog');
    await page.evaluate(()=>{window.holdNext=false;window.releaseNext()});
    await page.waitForFunction(()=>document.querySelectorAll('.test-case-picker-row').length===50);
    await suitePicker.getByRole('checkbox',{name:'Add TC-26 to the new suite',exact:true}).check();
    await suitePicker.getByRole('searchbox',{name:'Search test cases'}).fill('remote');
    await page.waitForFunction(()=>document.querySelectorAll('.test-case-picker-row').length===1);
    await suitePicker.getByRole('checkbox',{name:'Add TC-60 to the new suite',exact:true}).check();
    assert.match(await suitePicker.locator('.test-case-picker-heading').innerText(),/3 selected/,'Search retains selected cases outside its results');
    await suitePicker.getByRole('button',{name:'Open filters',exact:true}).click();
    const suiteFilters=page.getByRole('dialog',{name:'Filter Test Cases',exact:true});await suiteFilters.waitFor();
    await suiteFilters.getByRole('combobox',{name:'Filter test cases by module'}).selectOption('module-remote');
    await suiteFilters.getByRole('combobox',{name:'Filter test cases by status'}).selectOption('ready');
    await page.waitForFunction(()=>window.calls.pages.some(input=>input.module_id==='module-remote'&&input.status==='ready'));
    await suiteFilters.getByRole('button',{name:'Clear filters',exact:true}).click();
    await page.keyboard.press('Escape');
    assert.equal(await dialog.isVisible(),true,'Closing nested filters leaves Suite creation open');
    await suitePicker.getByRole('searchbox',{name:'Search test cases'}).fill('');
    await suitePicker.getByRole('checkbox',{name:'Remove TC-1 from the new suite',exact:true}).waitFor();
    await suitePicker.getByRole('button',{name:'Move Remote boundary case up',exact:true}).click();
    await suitePicker.getByRole('button',{name:'Move Remote boundary case up',exact:true}).click();
    await suitePicker.getByRole('button',{name:'Move Remote boundary case down',exact:true}).click();
    await suitePicker.getByRole('button',{name:'Move Remote boundary case up',exact:true}).click();
    assert.deepEqual(await suitePicker.locator('.test-case-picker-row.is-selected .test-case-picker-id').allTextContents(),['TC-60','TC-1','TC-26'],'Both arrow directions update the shared ordered selection');
    for(const width of [1440,390]){
      await page.setViewportSize({width,height:width===390?844:1000});
      if(width===390){
        const body=dialog.locator('.suite-modal-body');await body.evaluate(node=>node.scrollTop=0);
        const bounds=await body.boundingBox();await page.mouse.move(bounds.x+bounds.width-8,bounds.y+60);await page.mouse.wheel(0,240);
        await page.waitForFunction(()=>document.querySelector('.suite-authoring-modal .suite-modal-body').scrollTop>0);
        assert.equal(await dialog.evaluate(node=>node.scrollTop),0,'Mobile wheel scrolls Suite content, keeping its frame fixed');
      }
      for(const theme of ['light','dark']){
        await page.evaluate(theme=>document.documentElement.setAttribute('data-theme',theme),theme);
        await suitePicker.locator('.test-case-picker-toolbar').scrollIntoViewIfNeeded();
        const geometry=await suitePicker.locator('.test-case-picker-toolbar').evaluate(node=>{
          const input=node.querySelector('input').getBoundingClientRect();
          const select=node.querySelector('button[aria-label="Select all visible Test Cases"]').getBoundingClientRect();
          const clear=[...node.querySelectorAll('button')].find(button=>button.textContent==='Clear').getBoundingClientRect();
          return{inline:Math.abs(input.y+input.height/2-select.y-select.height/2)<2&&Math.abs(input.y+input.height/2-clear.y-clear.height/2)<2,inputWidth:input.width,within:input.left>=0&&clear.right<=innerWidth+1};
        });
        assert.equal(geometry.inline,true,`${width}/${theme}: suite search, Select all and Clear stay inline`);
        assert.equal(geometry.within,true);assert.ok(geometry.inputWidth>70,`${width}/${theme}: suite search remains usable`);
        await page.screenshot({path:`${artifacts}/create-suite-${width}-${theme}.png`,animations:'disabled'});
      }
    }
    await page.setViewportSize({width:1440,height:1000});await page.emulateMedia({reducedMotion:'reduce'});await page.evaluate(()=>document.documentElement.removeAttribute('data-theme'));
    await dialog.getByRole('button',{name:'Create Suite',exact:true}).click();
    await page.waitForFunction(()=>window.calls.create.length===1);
    assert.equal(await page.evaluate(()=>window.calls.create[0].name),'Fast reusable suite');
    assert.deepEqual(await page.evaluate(()=>window.calls.create[0].test_case_ids),['case-60','case-1','case-26'],'Atomic Create saves the arrow order across loaded pages and server search');
    assert.equal(await page.evaluate(()=>window.calls.assign.length),0,'Suite metadata and selected cases are saved in one request');

    await page.goto(base+'?mode=design-run');
    await page.getByRole('checkbox',{name:'Select Test Suite Checkout regression',exact:true}).check();
    await page.getByRole('button',{name:'Run manually',exact:true}).click();
    const runDialog=page.getByRole('dialog',{name:'Create run',exact:true});await runDialog.waitFor();
    await runDialog.getByRole('textbox',{name:'Run name',exact:true}).fill('Typed while suite defaults load');
    await runDialog.getByLabel('Start date',{exact:true}).fill('2026-10-10');
    await runDialog.getByLabel('End date',{exact:true}).fill('2026-10-12');
    await runDialog.getByRole('combobox',{name:'Release',exact:true}).selectOption('typed-release');
    assert.equal(await runDialog.getByRole('button',{name:'Create Manual Run',exact:true}).isDisabled(),true,'Submit waits for untouched delivery defaults');
    assert.equal(await page.locator('.screen-loading-overlay').count(),0,'Scope prefill does not block the form with a screen loader');
    await runDialog.locator('form').evaluate(form=>form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));
    assert.equal(await page.evaluate(()=>window.calls.runs.length),0,'Form submit cannot silently skip a pending default');
    await page.evaluate(()=>{window.holdRunScope=false;window.releaseRunScope()});
    await page.waitForFunction(()=>document.querySelector('select')&&window.calls.all.some(call=>call.path==='requirements.get'));
    await runDialog.getByRole('button',{name:'Create Manual Run',exact:true}).waitFor({state:'visible'});
    await page.waitForFunction(()=>document.querySelector('.execution-create-form button[type="submit"]')?.disabled===false);
    assert.equal(await runDialog.getByRole('combobox',{name:'Release',exact:true}).inputValue(),'typed-release','Late default never overwrites the tester choice');
    assert.equal(await runDialog.getByRole('combobox',{name:'Sprint',exact:true}).inputValue(),'Sprint planned','Untouched sprint uses exact selected-suite linkage');
    assert.equal(await runDialog.getByRole('textbox',{name:'Run name',exact:true}).inputValue(),'Typed while suite defaults load');
    assert.equal(await runDialog.getByLabel('Start date',{exact:true}).inputValue(),'2026-10-10');
    assert.equal(await runDialog.getByLabel('End date',{exact:true}).inputValue(),'2026-10-12');
    const runCalls=await page.evaluate(()=>window.calls);
    assert.equal(runCalls.pages.filter(input=>input.suite_ids).length,3,'Only selected suite cases resolve in 25-record pages');
    assert.equal(runCalls.pages.every(input=>input.suite_ids==='suite-existing'&&input.projection==='picker'),true);
    assert.equal(runCalls.all.filter(call=>call.path==='requirements.get').length,1,'Only linked Story metadata resolves');
    assert.equal(runCalls.all.some(call=>call.path==='requirements.list'),false);
    await page.screenshot({path:artifacts+'/design-run-prefill.png'});
    await runDialog.getByRole('button',{name:'Create Manual Run',exact:true}).click();
    await page.waitForFunction(()=>window.calls.runs.length===1);
    assert.deepEqual(await page.evaluate(()=>{const input=window.calls.runs[0];return{suite_ids:input.suite_ids,release:input.release,sprint:input.sprint,start_date:input.start_date,end_date:input.end_date,name:input.name}}),{suite_ids:['suite-existing'],release:'typed-release',sprint:'Sprint planned',start_date:'2026-10-10',end_date:'2026-10-12',name:'Typed while suite defaults load'});
    await page.goto(base+'?mode=design-run');
    await page.getByRole('checkbox',{name:'Select Test Suite Checkout regression',exact:true}).check();
    await page.getByRole('button',{name:'Run manually',exact:true}).click();
    await runDialog.waitFor();
    await runDialog.getByRole('textbox',{name:'Run name',exact:true}).fill('Retained through delivery retry');
    await runDialog.getByLabel('Start date',{exact:true}).fill('2026-11-03');
    await page.waitForFunction(()=>typeof window.releaseRunScope==='function');
    await page.evaluate(()=>{window.holdRunScope=false;window.failRunScope=true;window.releaseRunScope()});
    await runDialog.getByRole('button',{name:'Retry delivery defaults'}).waitFor();
    assert.equal(await runDialog.getByRole('button',{name:'Create Manual Run',exact:true}).isDisabled(),true,'Failed scope cannot create a run with silently missing defaults');
    await runDialog.getByRole('button',{name:'Retry delivery defaults'}).click();
    await page.waitForFunction(()=>document.querySelector('.execution-create-form button[type="submit"]')?.disabled===false);
    assert.equal(await runDialog.getByRole('combobox',{name:'Release',exact:true}).inputValue(),'2026.10');
    assert.equal(await runDialog.getByRole('combobox',{name:'Sprint',exact:true}).inputValue(),'Sprint planned');
    assert.equal(await runDialog.getByRole('textbox',{name:'Run name',exact:true}).inputValue(),'Retained through delivery retry');
    assert.equal(await runDialog.getByLabel('Start date',{exact:true}).inputValue(),'2026-11-03');
    assert.deepEqual(errors,[]);assert.deepEqual(unexpected,[]);
  } finally {
    await browser?.close();
    await Promise.allSettled([unlink(html),unlink(tsx)]);
  }
});
