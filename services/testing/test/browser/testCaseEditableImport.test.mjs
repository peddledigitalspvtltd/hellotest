import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile, rm } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';

const require = createRequire(new URL('../../../../testengine/backend/package.json', import.meta.url));
const { chromium } = require('playwright');
const { expect } = require('playwright/test');
const root = new URL('../../../platform/frontend/', import.meta.url);

test('case import validates edited rows, keeps source numbers and retries only unqueued files', { timeout: 120000 }, async () => {
  const template = await readFile(new URL('./testCaseDataSets.test.mjs', import.meta.url), 'utf8');
  const fixture = runInNewContext(template.match(/const fixture\s*=\s*(`[^]*?`);/)[1])
    .replace('for(const methods of Object.values(api))', 'const { bulkImport: realBulkImport, validateBulkImport: realValidateBulkImport } = api.testCases; for(const methods of Object.values(api))')
    .replace('api.auth.session=async()=>session;', 'api.testCases.bulkImport=realBulkImport; api.testCases.validateBulkImport=realValidateBulkImport; api.auth.session=async()=>session;')
    .replace("initialEntries:['/test-cases?case=case1']", "initialEntries:['/test-cases']");
  const name = `case-editable-import-${randomUUID()}`;
  const tsx = new URL(`${name}.tsx`, root);
  const html = new URL(`${name}.html`, root);
  let browser;

  try {
    await writeFile(tsx, fixture);
    await writeFile(html, `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module" src="/${name}.tsx"></script></body></html>`);
    browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_EXECUTABLE || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' });
    const page = await browser.newPage({ viewport: { width: 1280, height: 960 } });
    const errors = [];
    const validated = [];
    const queued = [];
    let failSecondFile = true;
    page.on('pageerror', error => errors.push(error.message));

    await page.route('**/api/**', route => {
      const path = new URL(route.request().url()).pathname;
      if (path.endsWith('/test-cases/import/validate')) {
        const input = route.request().postDataJSON();
        validated.push(input);
        const batch = input.batches[0];
        const index = batch.rows.findIndex(row => row.description === 'Bad server value');
        return route.fulfill({ json: index >= 0 ? { failed: 1, errors: [{ file_name: batch.file_name, row: batch.row_numbers[index], message: 'Review the description.' }] } : { failed: 0, errors: [] } });
      }
      if (path.endsWith('/test-cases/import')) {
        const input = route.request().postDataJSON();
        queued.push(input);
        if (input.batches[0].file_name === 'second.csv' && failSecondFile) {
          failSecondFile = false;
          return route.fulfill({ status: 422, json: { message: 'Try the remaining file again.' } });
        }
        return route.fulfill({ json: { transaction_id: `batch-${queued.length}`, queued: true } });
      }
      errors.push(`Unexpected request ${path}`);
      return route.abort();
    });

    await page.goto(`${process.env.VITE_TEST_URL || 'http://127.0.0.1:5197'}/${name}.html`);
    await page.getByRole('button', { name: 'Open create test case options', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Bulk Import', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: /Import test cases/ });
    const csvFile = (fileName, body) => ({ name: fileName, mimeType: 'text/csv', buffer: Buffer.from(body) });
    const importFile = dialog.getByLabel('Import file', { exact: true });
    const fileName = dialog.locator('.import-file-picker__name');
    const queueCases = dialog.getByRole('button', { name: 'Queue Test Cases', exact: true });
    const validateCases = dialog.getByRole('button', { name: 'Validate changes', exact: true });
    await expect(fileName).toHaveText('No file chosen');
    await expect(validateCases).toBeDisabled();
    await importFile.setInputFiles(csvFile('clearable.csv', 'Title\nClear this preview'));
    await expect(fileName).toHaveText('clearable.csv');
    await dialog.getByRole('button', { name: 'Clear', exact: true }).click();
    await expect(fileName).toHaveText('No file chosen');
    await importFile.setInputFiles([
      csvFile('first.csv', 'Title,Description,Priority,Ignore me\nOriginal title,Description,2,drop column\nDrop row,Invalid priority,9,delete\nKeep row,Bad server value,3,drop column'),
      csvFile('second.csv', 'Title,Description\nDrop from other file,Unneeded\nRemaining row,Useful')
    ]);
    await dialog.getByRole('button', { name: 'Remove Ignore me column', exact: true }).click();
    assert.ok(await dialog.evaluate(element => element.getBoundingClientRect().width > 1100));
    await expect(fileName).toHaveText('first.csv');
    await expect(dialog.getByText(/Rows parsed|Steps detected|Files staged|CSV batch prepared|test cases? from \d+ files?/i)).toHaveCount(0);
    for (const column of ['File', 'Source', 'Cases', 'Warnings']) {
      await expect(dialog.getByRole('columnheader', { name: column, exact: true })).toHaveCount(0);
    }
    await validateCases.click();
    await expect(dialog.getByRole('alert')).toContainText('first.csv · row 3 · Priority must be an integer from 1 to 5.');
    assert.equal(validated.length, 0, 'local validation blocks invalid rows before a request');
    await dialog.getByRole('button', { name: 'Remove row 3', exact: true }).click();
    const edit = async (label, value) => {
      await dialog.getByRole('button', { name: label, exact: true }).click();
      await expect(validateCases).toBeDisabled();
      await dialog.locator('textarea').fill(value);
      await dialog.getByRole('button', { name: 'Save value', exact: true }).click();
    };
    await edit('Edit Title, row 2', 'Revised title');
    const selection = dialog.getByLabel('File to review', { exact: true });
    await selection.selectOption({ label: 'second.csv' });
    await expect(fileName).toHaveText('second.csv');
    await dialog.getByRole('button', { name: 'Remove row 2', exact: true }).click();
    assert.equal(validated.length, 0, 'editing previews never submits data');

    await validateCases.click();
    await expect(dialog.getByRole('alert')).toContainText('first.csv · row 4 · Review the description.');
    assert.equal(queued.length, 0, 'reviewing a preview never queues an import');
    await selection.selectOption({ label: 'first.csv' });
    await expect(fileName).toHaveText('first.csv');
    await edit('Edit Description, row 4', 'Corrected, with punctuation.');
    await validateCases.click();
    const validatedPreview = dialog.getByText('Validation passed. Test cases are ready to queue.', { exact: true });
    await expect(validatedPreview).toBeVisible();
    assert.equal(queued.length, 0, 'successful validation leaves the preview open and queues nothing');
    await edit('Edit Priority, row 2', '4');
    await expect(validatedPreview).toHaveCount(0);
    const preflightCount = validated.length;
    await queueCases.click();
    await expect(dialog.getByText(/Only unqueued rows remain here/)).toBeVisible();
    assert.equal(validated.length, preflightCount + 2, 'queue revalidates both edited files');
    await expect(fileName).toHaveText('second.csv');
    assert.deepEqual(queued[0].batches[0], {
      file_name: 'first.csv', import_source: 'csv', row_offset: 0, row_numbers: [2, 4], rows: [
        { title: 'Revised title', description: 'Description', priority: 4 },
        { title: 'Keep row', description: 'Corrected, with punctuation.', priority: 3 }
      ]
    });
    assert.deepEqual(queued[1].batches[0].row_numbers, [3]);
    await edit('Edit Title, row 3', 'Edited retry');
    await queueCases.click();
    await expect(dialog).toHaveCount(0);
    assert.equal(queued.length, 3);
    assert.equal(queued[2].batches[0].file_name, 'second.csv');
    assert.deepEqual(queued[2].batches[0].row_numbers, [3]);
    assert.deepEqual(queued[2].batches[0].rows, [{ title: 'Edited retry', description: 'Useful' }]);
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    await Promise.all([rm(tsx, { force: true }), rm(html, { force: true })]);
  }
});
