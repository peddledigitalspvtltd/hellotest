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
  const page1Promise = page.waitForEvent('popup');
  await page.getByRole('link', { name: 'Open receipt' }).click();
  const page1 = await page1Promise;
  await page1.getByLabel('Password').fill(params['t.password']);
  await expect(page1.getByRole('heading')).toHaveText('Receipt confirmed');
  await page1.close();
});`;

test('the Plan previews Codegen instructions and appends the reviewed popup flow', { timeout: 90_000 }, async () => {
  const template = await readFile(new URL('../../../testing/test/browser/testCaseDataSets.test.mjs', import.meta.url), 'utf8');
  const fixture = runInNewContext(template.match(/const fixture\s*=\s*(`[\s\S]*?`);/)[1])
    .replace("import {TestCasesPage} from '/services/testing/frontend/pages/TestCasesPage';", "import {AutomationPage} from '/services/automation/frontend/pages/AutomationPage';import '/src/product-experience.css';")
    .replace('element:<TestCasesPage/>', 'element:<AutomationPage/>')
    .replace('const client=new QueryClient', `item.automated='yes';item.automation_status='ready';
      steps.splice(0,steps.length,{id:'existing',test_case_id:'case1',step_order:1,action:'Prepare checkout',expected_result:'',step_type:'web',automation_code:'await page.goto("https://store.test/");'});
      api.testSteps.list=async()=>structuredClone(steps);
      window.appendImportedSections=rows=>steps.push(...rows.map((row,index)=>({...row,id:'import-'+index,test_case_id:'case1',step_order:steps.length+index+1})));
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
    const errors = [], previews = [], commits = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/api/**', async route => {
      const path = new URL(route.request().url()).pathname;
      if (path.endsWith('/test-cases/case1/automation/codegen/preview')) {
        const input = route.request().postDataJSON();
        previews.push(input);
        const preview = compilePlaywrightCodegen(input.source);
        return route.fulfill({ json: { ...preview, ...(preview.ready ? { preview_key: `reviewed-${previews.length}` } : {}) } });
      }
      if (path.endsWith('/test-cases/case1/automation/codegen/import')) {
        const input = route.request().postDataJSON();
        commits.push(input);
        if (commits.length===1) return route.fulfill({status:409,json:{code:'AUTOMATION_CODEGEN_PLAN_CHANGED',message:'The plan changed after preview.'}});
        const converted = compilePlaywrightCodegen(input.source);
        await page.evaluate(rows => window.appendImportedSections(rows), converted.sections);
        return route.fulfill({ status: 201, json: { ids: ['import-0'], created: 1 } });
      }
      if (await fulfillAutomationFixtureRequest(page, route)) return;
      errors.push('Unexpected API ' + path);
      return route.abort();
    });

    await page.goto(`${process.env.VITE_TEST_URL || 'http://127.0.0.1:5197'}/${name}.html`);
    await page.getByRole('tab', { name: /^Plan/ }).click();
    await page.getByRole('button', { name: 'Import Playwright Codegen', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Import Playwright Codegen' });
    const input = dialog.getByLabel('Playwright Codegen source', { exact: true });
    const fileInput = dialog.getByLabel('Playwright Codegen file', { exact: true });
    const previewButton = dialog.getByRole('button', { name: 'Preview instructions', exact: true });
    await expect(previewButton).toBeDisabled();
    await input.fill("await page.evaluate(() => document.title);");
    await previewButton.click();
    await expect(dialog.getByRole('alert')).toContainText('Line 1');
    await expect(dialog.getByRole('button', { name: 'Add sections to plan' })).toHaveCount(0);
    await fileInput.setInputFiles({name:'large.spec.ts',mimeType:'text/plain',buffer:Buffer.alloc(64_001,97)});
    await expect(dialog.getByRole('alert')).toContainText('Split recordings larger than 64 KB');
    await expect(previewButton).toBeDisabled();
    assert.equal(previews.length,1);
    await fileInput.setInputFiles({name:'relative.spec.ts',mimeType:'text/plain',buffer:Buffer.from("await page.goto('/checkout');")});
    await expect(input).toHaveValue("await page.goto('/checkout');");
    await previewButton.click();
    await expect(dialog).toContainText('Select a Test Environment with the application base URL before running these sections.');
    await dialog.getByRole('button',{name:'Edit Playwright source'}).click();
    await fileInput.setInputFiles({name:'checkout.spec.ts',mimeType:'text/plain',buffer:Buffer.from(source)});
    await expect(input).toHaveValue(source);
    await previewButton.click();
    const preview = dialog.getByRole('list', { name: 'Imported instructions' });
    await expect(preview.getByRole('listitem')).toHaveText([
      'Click Open receipt link and open Popup 1', 'Type @t.password into Popup 1 → Password field',
      'Verify text Popup 1 → heading Receipt confirmed', 'Close Popup 1'
    ]);
    await expect(dialog).toContainText('This import uses scoped test data @t.password.');
    await expect(input).toHaveCount(0);
    assert.equal(commits.length, 0);
    await dialog.getByRole('button', { name: 'Add sections to plan', exact: true }).click();
    await expect(dialog.getByRole('alert')).toContainText('The plan changed after preview.');
    await expect(dialog.getByRole('button',{name:'Add sections to plan',exact:true})).toHaveCount(0);
    await dialog.getByRole('button',{name:'Preview again',exact:true}).click();
    await expect(preview.getByRole('listitem')).toHaveCount(4);
    await dialog.getByRole('button', { name: 'Add sections to plan', exact: true }).click();
    await expect(dialog).toBeHidden();
    const sections = page.locator('.automation-program-section');
    await expect(sections).toHaveCount(2);
    await expect(sections.first()).toContainText('Prepare checkout');
    await expect(sections.last()).toContainText('Receipt confirmed');
    await expect(sections.last()).not.toContainText('Promise.all');
    assert.equal(previews.length, 4);
    assert.deepEqual(commits, [{source,preview_key:'reviewed-3'},{source,preview_key:'reviewed-4'}]);
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    await Promise.all([rm(entry, { force: true }), rm(html, { force: true })]);
  }
});
