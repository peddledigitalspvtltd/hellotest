import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { fulfillAutomationFixtureRequest } from './helpers/automationFixtureTransport.mjs';

const engineRequire = createRequire(new URL('../../../../testengine/backend/package.json', import.meta.url));
const { chromium } = engineRequire('playwright');
const { expect } = engineRequire('playwright/test');
const { compilePlaywrightCodegen } = createRequire(import.meta.url)('../../backend/lib/recording/automationCodegenImport.js');
const root = new URL('../../../platform/frontend/', import.meta.url);
const source = `import { test, expect } from '@playwright/test';
test('Review receipt', async ({ page }) => {
  await page.goto('https://store.test/checkout');
  const page1Promise = page.waitForEvent('popup');
  await page.getByRole('link', { name: 'Open receipt' }).click();
  const page1 = await page1Promise;
  await page1.getByLabel('Password').fill(params['t.password']);
  await expect(page1.getByRole('heading')).toHaveText('Receipt confirmed');
  await page1.close();
});`;

test('case creation previews Codegen instructions and saves the reviewed popup flow to the new Plan', { timeout: 90_000 }, async () => {
  const template = await readFile(new URL('../../../testing/test/browser/testCaseDataSets.test.mjs', import.meta.url), 'utf8');
  const fixture = runInNewContext(template.match(/const fixture\s*=\s*(`[\s\S]*?`);/)[1])
    .replace("import {TestCasesPage} from '/services/testing/frontend/pages/TestCasesPage';", "import {AutomationPage} from '/services/automation/frontend/pages/AutomationPage';import '/src/product-experience.css';")
    .replace('element:<TestCasesPage/>', 'element:<AutomationPage/>')
    .replace("path:'/test-cases'", "path:'/automation'")
    .replace("initialEntries:['/test-cases?case=case1']", "initialEntries:['/automation?case=case1']")
    .replace('for(const methods of Object.values(api))', 'const {create: createCase, getCreateReceipt} = api.testCases;\nfor(const methods of Object.values(api))')
    .replace('const client=new QueryClient', `item.automated='yes';item.automation_status='ready';
      steps.splice(0,steps.length,{id:'existing',test_case_id:'case1',step_order:1,action:'Prepare checkout',expected_result:'',step_type:'web',automation_code:'await page.goto("https://store.test/");'});
      const cases=[item];const plans=new Map([[item.id,steps]]);
      api.testCases.listPage=async()=>({items:structuredClone(cases),next_cursor:null,is_last:true});
      api.testCases.list=async()=>structuredClone(cases);
      api.testCases.get=async id=>structuredClone(cases.find(row=>row.id===id)||item);
      api.testSteps.list=async input=>structuredClone(plans.get(input?.test_case_id)||[]);
      window.saveImportedCase=input=>{
        const rows=input.steps||[];
        const id='imported-case';
        const created={...item,...input,id,display_id:'TC-2',revision:1,step_count:rows.length,detail_complete:true};
        cases.push(created);
        plans.set(id,rows.map((row,index)=>({...row,id:'import-'+index,test_case_id:id,step_order:index+1})));
        return created;
      };
      api.testCases.create=createCase;
      api.testCases.getCreateReceipt=getCreateReceipt;
      window.buildCalls=[];
      api.testCases.buildAutomationBatch=async input=>{window.buildCalls.push(input);throw new Error('Imported instructions must not queue an AI build.');};
      const client=new QueryClient`);
  const name = 'automation-codegen-' + randomUUID();
  const entry = new URL(name + '.tsx', root), html = new URL(name + '.html', root);
  let browser;
  try {
    await writeFile(entry, fixture);
    await writeFile(html, `<!doctype html><html><body><div id="root"></div><script type="module" src="/${name}.tsx"></script></body></html>`);
    browser = await chromium.launch({ executablePath: process.env.CHROME_EXECUTABLE, headless: true });
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    page.setDefaultTimeout(15_000);
    const errors = [], previews = [], commits = [], receiptReads = [];
    let saved;
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/api/**', async route => {
      const request = route.request(), url = new URL(request.url()), path = url.pathname;
      if (path.endsWith('/automation/codegen/preview') && request.method()==='POST') {
        const input = request.postDataJSON();
        previews.push(input);
        return route.fulfill({ json: compilePlaywrightCodegen(input.source) });
      }
      if (path.endsWith('/test-cases') && request.method()==='POST') {
        const input = request.postDataJSON(), key = request.headers()['idempotency-key'];
        commits.push({ input, key });
        assert.ok(key, 'Case creation pins a request identity.');
        assert.equal(saved, undefined, 'A recovered receipt must not create a second case.');
        const {id,display_id} = await page.evaluate(value => window.saveImportedCase(value), input);
        saved = {key, receipt:{id,display_id}};
        return route.fulfill({status:503,json:{message:'The create response was unavailable.'}});
      }
      const receiptPath = /\/test-cases\/create-receipts\/([^/]+)$/.exec(path);
      if (receiptPath && request.method()==='GET') {
        const key = decodeURIComponent(receiptPath[1]);
        receiptReads.push({key, appTypeId:url.searchParams.get('app_type_id')});
        return route.fulfill({json:{receipt:saved?.key===key?saved.receipt:null}});
      }
      if (await fulfillAutomationFixtureRequest(page, route)) return;
      errors.push('Unexpected API ' + path);
      return route.abort();
    });

    await page.goto(`${process.env.VITE_TEST_URL || 'http://127.0.0.1:5197'}/${name}.html`);
    await page.getByRole('tab', { name: /^Plan/ }).click();
    const sections = page.locator('.automation-program-section');
    await expect(sections).toHaveCount(1);
    await expect(sections.first()).toContainText('Prepare checkout');
    await expect(page.getByText('Import Playwright Codegen', { exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: 'Back to automation case tiles', exact: true }).click();
    await page.getByRole('button', { name: 'Create automation case', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Create automation case' });
    const caseType = dialog.getByLabel('Automation case type', { exact: true });
    const importCodegen = dialog.getByText('Import Playwright Codegen', { exact: true });
    const title = dialog.getByLabel('Automation case name', { exact: true });
    const startUrl = dialog.getByLabel('Automation case start URL', { exact: true });
    const create = dialog.getByRole('button', { name: 'Create case', exact: true });
    const addCodegen = dialog.getByRole('button', { name: 'Add sections to plan', exact: true });
    const input = dialog.getByLabel('Playwright Codegen source', { exact: true });
    const fileInput = dialog.getByLabel('Playwright Codegen file', { exact: true });
    const previewButton = dialog.getByRole('button', { name: 'Preview instructions', exact: true });
    const preview = dialog.getByRole('list', { name: 'Imported instructions' });
    await caseType.selectOption('api');
    await expect(importCodegen).toHaveCount(0);
    await caseType.selectOption('android');
    await expect(importCodegen).toHaveCount(0);
    await caseType.selectOption('unified');
    await expect(importCodegen).toBeVisible();
    await dialog.getByRole('button', { name: 'Author steps', exact: true }).click();
    await title.fill('Mixed case draft');
    await startUrl.fill('https://store.test/checkout');
    await expect(create).toBeEnabled();
    await importCodegen.click();
    await input.fill("await page.goto('/checkout');");
    await expect(create).toBeDisabled();
    await previewButton.click();
    await expect(preview.getByRole('listitem')).toHaveCount(1);
    await expect(dialog).toContainText('Select a Test Environment with the application base URL before running these sections.');
    await expect(addCodegen).toBeEnabled();
    await expect(create).toBeDisabled();
    assert.deepEqual(previews[0], {app_type_id:'a',automation_case_type:'unified',source:"await page.goto('/checkout');"});
    await dialog.getByRole('button', { name: 'Edit Playwright source', exact: true }).click();
    await dialog.getByRole('button', { name: 'Cancel import', exact: true }).click();
    await expect(input).toBeHidden();
    await expect(create).toBeEnabled();
    await expect(title).toHaveValue('Mixed case draft');

    await dialog.getByRole('button', { name: 'Add step', exact: true }).click();
    await dialog.getByLabel('Draft step 1 type', { exact: true }).selectOption('api');
    await dialog.getByLabel('Draft step 1 action', { exact: true }).fill('Review webhook result');
    await importCodegen.click();
    await input.fill("await page.goto('/checkout');");
    await previewButton.click();
    await addCodegen.click();
    await expect(dialog.getByLabel('Draft step 1 type', { exact: true })).toHaveValue('api');
    await expect(dialog.getByLabel('Draft step 1 action', { exact: true })).toHaveValue('Review webhook result');
    const draftSteps = dialog.locator('.automation-draft-behavior');
    await expect(draftSteps).toHaveCount(2);
    await expect(draftSteps.nth(1).locator('summary')).toContainText('/checkout');
    await expect(draftSteps.nth(1).locator('summary')).toContainText('WEB');
    await expect(title).toHaveValue('Mixed case draft');
    assert.equal(commits.length,0);
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(dialog).toBeHidden();

    await page.getByRole('button', { name: 'Create automation case', exact: true }).click();
    await caseType.selectOption('web');
    await dialog.getByRole('button', { name: 'AI agent', exact: true }).click();
    await expect(input).toBeHidden();
    await importCodegen.click();
    await expect(previewButton).toBeDisabled();
    await input.fill("await page.evaluate(() => document.title);");
    await previewButton.click();
    await expect(dialog.getByRole('alert')).toContainText('Line 1');
    await expect(addCodegen).toHaveCount(0);
    await fileInput.setInputFiles({name:'large.spec.ts',mimeType:'text/plain',buffer:Buffer.alloc(64_001,97)});
    await expect(dialog.getByRole('alert')).toContainText('Split recordings larger than 64 KB');
    await expect(previewButton).toBeDisabled();
    assert.equal(previews.length,3);
    await fileInput.setInputFiles({name:'checkout.spec.ts',mimeType:'text/plain',buffer:Buffer.from(source)});
    await expect(input).toHaveValue(source);
    await previewButton.click();
    await expect(preview.getByRole('listitem')).toHaveCount(5);
    await expect(preview.getByRole('listitem').first()).toContainText('https://store.test/checkout');
    assert.deepEqual((await preview.getByRole('listitem').allTextContents()).slice(1), [
      'Click Open receipt link and open Popup 1', 'Type @t.password into Popup 1 → Password field',
      'Verify text Popup 1 → heading Receipt confirmed', 'Close Popup 1'
    ]);
    await expect(dialog).toContainText('This import uses scoped test data @t.password.');
    await expect(input).toHaveCount(0);
    assert.equal(commits.length, 0);
    await addCodegen.click();
    await expect(preview).toBeHidden();
    await expect(title).toHaveValue('Review receipt');
    await expect(startUrl).toHaveValue('https://store.test/checkout');
    await expect(dialog.getByText('Click Open receipt link and open Popup 1',{exact:true}).first()).toBeVisible();
    await title.fill('Imported receipt flow');
    assert.equal(commits.length,0,'Reviewing and staging instructions do not create a case.');
    await create.click();
    await expect(dialog).toBeHidden();
    await expect(page.getByRole('tab',{name:/^Plan/})).toHaveAttribute('aria-selected','true');
    await expect(sections).toHaveCount(2);
    await expect(sections.first()).toContainText('https://store.test/checkout');
    await expect(sections.last()).toContainText('Receipt confirmed');
    await expect(sections.last()).not.toContainText('Promise.all');
    await expect(page.getByText('Import Playwright Codegen',{exact:true})).toHaveCount(0);
    assert.equal(previews.length,4);
    assert.deepEqual(previews.at(-1),{app_type_id:'a',automation_case_type:'web',source});
    assert.equal(commits.length,1);
    const {input:savedInput,key}=commits[0];
    assert.equal(savedInput.title,'Imported receipt flow');
    assert.equal(savedInput.automation_start_url,'https://store.test/checkout');
    assert.equal(savedInput.automation_status,'ready');
    assert.deepEqual(savedInput.steps.map(({step_type,step_order,automation_code})=>({step_type,step_order,automation_code})),
      compilePlaywrightCodegen(source).sections.map(({step_type,step_order,automation_code})=>({step_type,step_order,automation_code})));
    assert.deepEqual(receiptReads,[{key,appTypeId:'a'}]);
    assert.deepEqual(await page.evaluate(()=>window.buildCalls),[]);
    await page.getByRole('button', { name: 'Back to automation case tiles', exact: true }).click();
    await page.getByRole('button', { name: 'Create automation case', exact: true }).click();
    await expect(caseType).toHaveValue('');
    await expect(title).toHaveValue('');
    await expect(dialog.locator('.automation-draft-behavior')).toHaveCount(0);
    await caseType.selectOption('web');
    await expect(startUrl).toHaveValue('');
    await expect(input).toBeHidden();
    await importCodegen.click();
    await expect(input).toHaveValue('');
    await expect(preview).toHaveCount(0);
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    await Promise.all([rm(entry, { force: true }), rm(html, { force: true })]);
  }
});
