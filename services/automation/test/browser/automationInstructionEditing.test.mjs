import { fulfillAutomationFixtureRequest } from './helpers/automationFixtureTransport.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,writeFile,rm,mkdir} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {runInNewContext} from 'node:vm';
import {createRequire} from 'node:module';
const require=createRequire(new URL('../../../../testengine/backend/package.json',import.meta.url));
const {chromium}=require('playwright'),{expect}=require('playwright/test');
const root=new URL('../../../platform/frontend/',import.meta.url);

test('section and instruction editors select, copy, reorder and save complete multiline instructions',{timeout:90000},async()=>{
 const template=await readFile(new URL('../../../testing/test/browser/testCaseDataSets.test.mjs',import.meta.url),'utf8');
 let fixture=runInNewContext(template.match(/const fixture\s*=\s*(`[\s\S]*?`);/)[1]);
 fixture=fixture.replace("import {TestCasesPage} from '/services/testing/frontend/pages/TestCasesPage';","import {AutomationPage} from '/services/automation/frontend/pages/AutomationPage';import '/src/product-experience.css';").replace('element:<TestCasesPage/>','element:<AutomationPage/>');
 const fill='await web.fill(\n  "Login.Email",\n  params["t.user"]\n);';
 const block='if (true) { await web.click("Login.Submit"); await web.expectText("Ready"); }';
 const source='// @hellotest-options optional\nawait web.goto("/login"); '+fill+' '+block;
 const wrapped='import { test } from "@playwright/test";\ntest.beforeEach(async () => { await setup(); });\ntest("Sign in", async () => {\n'+source+'\n});';
 const target='const target = page.getByRole("button", {name: "Continue"});';
 const recordedWait='await web.waitForRecordedTarget(target, "visible-enabled");';
 const dependent='await web.goto("/login");\n'+target+'\n'+recordedWait+'\nawait target.click();';
 fixture=fixture.replace('const client=new QueryClient',`item.automated='yes';item.automation_status='ready';window.instructionSaves=[];const instructionFlags=new URLSearchParams(location.search);steps.splice(0,steps.length,{id:'s1',test_case_id:'case1',step_order:1,action:'Sign in',expected_result:'Welcome',step_type:'web',automation_code:instructionFlags.has('wrapper')?${JSON.stringify(wrapped)}:instructionFlags.has('dependencies')?${JSON.stringify(dependent)}:${JSON.stringify(source)}});api.testSteps.list=async()=>structuredClone(steps);api.testSteps.update=async(id,input)=>{window.instructionSaves.push(input);Object.assign(steps.find(step=>step.id===id),input);return structuredClone(steps.find(step=>step.id===id));};const client=new QueryClient`);
 const name='automation-instruction-edit-'+randomUUID();let browser;
 try{
  await writeFile(new URL(name+'.tsx',root),fixture);await writeFile(new URL(name+'.html',root),`<html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module" src="/${name}.tsx"></script></body></html>`);
  browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_EXECUTABLE||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});
  const page=await browser.newPage({viewport:{width:1440,height:1000}});page.setDefaultTimeout(15000);const errors=[];page.on('pageerror',error=>errors.push(error.message));await page.route('**/api/**',async route=>{if (await fulfillAutomationFixtureRequest(page, route)) return;errors.push('Unexpected API '+route.request().url());return route.abort();});
  await page.goto(`${process.env.VITE_TEST_URL||'http://127.0.0.1:5197'}/${name}.html`);await page.getByRole('tab',{name:/^Plan/}).click();
  const section=page.locator('.automation-program-section').first();const toggle=section.locator('button[aria-controls="automation-plan-step-s1"]');if(await toggle.getAttribute('aria-expanded')!=='true')await toggle.click();
  await expect(section.locator('.automation-instruction-line')).toHaveCount(5);await expect(section.locator('.automation-instruction-line').last()).toContainText('Verify text');
  await section.getByRole('button',{name:'Edit',exact:true}).click();let dialog=page.getByRole('dialog',{name:'Edit section',exact:true});let editor=dialog.getByRole('region',{name:'Instruction editor'});
  await expect(editor.getByRole('textbox')).toHaveCount(0);
  await expect(editor.locator('.automation-instruction-editor-preview')).toHaveCount(3);
  await expect(editor.locator('.automation-instruction-editor-preview').nth(1)).toContainText('Type');
  await expect(editor.locator('.automation-instruction-editor-preview').last()).toContainText('Verify text');
  await expect(editor).not.toContainText('await web.');
  await editor.getByLabel('Select instruction 1',{exact:true}).check();await editor.getByRole('button',{name:'Copy selected instructions',exact:true}).click();await editor.getByRole('button',{name:'Paste after instruction 3',exact:true}).click();await expect(editor.locator('.automation-instruction-editor-preview')).toHaveCount(4);await editor.getByRole('button',{name:'Move instruction 4 up',exact:true}).click();await editor.getByRole('button',{name:'Remove instruction 3',exact:true}).click();
  await editor.getByRole('button',{name:'Edit source',exact:true}).click();editor=dialog.getByRole('region',{name:'Instruction source editor'});
  await expect(editor.getByLabel('Instruction 2',{exact:true})).toHaveValue(fill);await expect(editor.getByLabel('Instruction 3',{exact:true})).toHaveValue(block);
  await editor.getByLabel('Instruction 2',{exact:true}).fill('await web.fill(\n');await expect(editor.getByRole('textbox')).toHaveCount(3);await editor.getByLabel('Instruction 2',{exact:true}).fill(fill.replace('Login.Email','Login.ReviewedEmail'));
  await page.setViewportSize({width:390,height:844});assert.ok(await editor.evaluate(el=>el.scrollWidth<=el.clientWidth+1),'instruction controls fit mobile');
  if(process.env.UI_REVIEW_ARTIFACT_DIR){await mkdir(process.env.UI_REVIEW_ARTIFACT_DIR,{recursive:true});await dialog.screenshot({path:process.env.UI_REVIEW_ARTIFACT_DIR+'/section-instructions-mobile.png'});}
  await page.setViewportSize({width:1440,height:1000});await dialog.getByRole('button',{name:'Save section',exact:true}).click();await page.waitForFunction(()=>window.instructionSaves.length===1);const saved=await page.evaluate(()=>window.instructionSaves[0]);assert.match(saved.automation_code,/^\/\/ @hellotest-options optional/);assert.match(saved.automation_code,/Login.ReviewedEmail/);assert.match(saved.automation_code,/if \(true\) \{ await web.click/);assert.equal(saved.expected_result,'Welcome');
  await dialog.getByRole('button',{name:'Edit instructions',exact:true}).click();dialog=page.getByRole('dialog',{name:'Step 1 automation studio',exact:true});editor=dialog.getByRole('region',{name:'Instruction editor'});await expect(editor.getByRole('textbox')).toHaveCount(0);
  const studioSource=dialog.getByPlaceholder('// Add HelloTest keyword code or CodedJS for this step.');
  await expect(studioSource).toBeHidden();
  await dialog.getByRole('combobox',{name:'Keyword'}).selectOption('codedJS');
  await expect(studioSource).toBeHidden();
  await dialog.getByRole('button',{name:'Use code',exact:true}).click();
  await expect(studioSource).toBeVisible();
  await dialog.getByText('Automation code',{exact:true}).click();
  await expect(studioSource).toBeHidden();
  await editor.getByRole('button',{name:'Edit source',exact:true}).click();editor=dialog.getByRole('region',{name:'Instruction source editor'});await editor.getByRole('button',{name:'Move instruction 3 up',exact:true}).click();await expect(editor.getByLabel('Instruction 2',{exact:true})).toHaveValue(block);await editor.getByRole('button',{name:'Move instruction 2 down',exact:true}).click();await editor.getByRole('button',{name:'Insert instruction',exact:true}).click();await editor.getByLabel('Instruction 4',{exact:true}).fill('await web.expectVisible("Login.Receipt");');await editor.getByRole('button',{name:'Return to Instructions',exact:true}).click();editor=dialog.getByRole('region',{name:'Instruction editor'});await expect(editor.locator('.automation-instruction-editor-preview').last()).toContainText('Login.Receipt');await dialog.getByRole('button',{name:'Save automation',exact:true}).click();await page.waitForFunction(()=>window.instructionSaves.length===2);assert.match(await page.evaluate(()=>window.instructionSaves[1].automation_code),/Login.Receipt/);
  await page.goto(`${process.env.VITE_TEST_URL||'http://127.0.0.1:5197'}/${name}.html?wrapper=1`);await page.getByRole('tab',{name:/^Plan/}).click();await page.locator('.automation-program-section').first().getByRole('button',{name:'Edit',exact:true}).click();dialog=page.getByRole('dialog',{name:'Edit section',exact:true});editor=dialog.getByRole('region',{name:'Instruction editor'});await expect(editor.getByRole('textbox')).toHaveCount(0);await expect(editor.getByText(/surrounding wrapper are preserved/)).toBeVisible();await editor.getByRole('button',{name:'Move instruction 3 up',exact:true}).click();await editor.getByRole('button',{name:'Edit source',exact:true}).click();editor=dialog.getByRole('region',{name:'Instruction source editor'});await expect(editor.getByLabel('Instruction 2',{exact:true})).toHaveValue(block);await dialog.getByRole('button',{name:'Save section',exact:true}).click();await page.waitForFunction(()=>window.instructionSaves.length===1);const wrappedSave=await page.evaluate(()=>window.instructionSaves[0].automation_code);assert.match(wrappedSave,/import \{ test \} from \"@playwright\/test\"/);assert.match(wrappedSave,/test.beforeEach\(async \(\) => \{ await setup\(\); \}\);/);assert.match(wrappedSave,/test\(\"Sign in\", async \(\) => \{/);assert.match(wrappedSave,/\}\);$/);
  await page.goto(`${process.env.VITE_TEST_URL||'http://127.0.0.1:5197'}/${name}.html?dependencies=1`);
  await page.getByRole('tab',{name:/^Plan/}).click();
  await page.locator('.automation-program-section').first().getByRole('button',{name:'Edit',exact:true}).click();
  dialog=page.getByRole('dialog',{name:'Edit section',exact:true});
  editor=dialog.getByRole('region',{name:'Instruction editor'});
  await expect(editor.locator('.automation-instruction-editor-preview')).toHaveCount(2);
  await expect(editor.locator('.automation-instruction-editor-preview').last()).toContainText('Click Continue button');
  await expect(editor).not.toContainText('waitForRecordedTarget');
  await expect(editor.getByLabel('Select instruction 2',{exact:true})).toBeDisabled();
  for(const name of ['Copy instruction 2','Paste after instruction 1','Move instruction 2 up','Remove instruction 2']){
   await expect(editor.getByRole('button',{name,exact:true})).toBeDisabled();
  }
  await editor.getByRole('button',{name:'Edit source',exact:true}).click();
  editor=dialog.getByRole('region',{name:'Instruction source editor'});
  await expect(editor.getByLabel('Instruction 2',{exact:true})).toHaveValue(target);
  await expect(editor.getByLabel('Instruction 3',{exact:true})).toHaveValue(recordedWait);
  await expect(editor.getByLabel('Instruction 4',{exact:true})).toHaveValue('await target.click();');
  assert.deepEqual(errors,[]);
 }finally{await browser?.close();await Promise.all([rm(new URL(name+'.tsx',root),{force:true}),rm(new URL(name+'.html',root),{force:true})]);}
});
