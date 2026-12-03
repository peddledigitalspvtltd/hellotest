const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { createRequire } = require('node:module');
const test = require('node:test');

const serviceFile = require.resolve('../../backend/services/automationCodegenImport.service');
const authoringFile = require.resolve('../../backend/services/automationAuthoringAdmission.service');
const { createAuthoringAdmission } = require(authoringFile);
const source = `import { test, expect } from '@playwright/test';
test('Checkout', async ({ page }) => {
  await page.goto('https://store.test/checkout');
  await page.getByRole('button', { name: 'Pay', exact: true }).click();
  await expect(page.getByRole('status')).toHaveText('Saved');
});`;

function fixture() {
  const testCase = { id: 'case', app_type_id: 'app', project_id: 'project', automated: 'yes', app_type_kind: 'web' };
  const existing = { id: 'previous', step_type: 'web', step_order: 1, action: 'Prepare checkout' };
  const steps = [existing];
  const commits = [];
  let inTransaction = false;
  let busy = null;
  const db = {
    transaction: action => async () => {
      assert.equal(inTransaction, false);
      inTransaction = true;
      try { return await action(); }
      finally { inTransaction = false; }
    },
    prepare: sql => ({
      get: async id => {
        if (sql.includes('pg_advisory_xact_lock')) {
          assert.equal(inTransaction, true);
          assert.equal(id, 'app');
          return {};
        }
        assert.equal(id, 'case');
        if (inTransaction) assert.match(sql, /FOR UPDATE OF tc FOR SHARE OF app/);
        return { ...testCase };
      },
      all: async () => {
        assert.equal(inTransaction, true);
        if (sql.includes('FOR SHARE OF tc')) return [testCase];
        assert.match(sql, /automation_recording_imports|automation_case_links/);
        return [];
      }
    })
  };
  const obsDb = {
    prepare: sql => ({
      all: async () => {
        assert.match(sql, /workspace_transactions/);
        return busy ? [{ id: 'activity', action: busy, status: 'running' }] : [];
      },
      get: async () => {
        assert.match(sql, /automation_generator_jobs/);
        return null;
      }
    })
  };
  const testSteps = {
    getTestSteps: async ({ test_case_id }) => {
      assert.equal(test_case_id, testCase.id);
      return structuredClone(steps);
    },
    createTestSteps: async input => {
      assert.equal(inTransaction, true);
      assert.equal(input.insertion_index, steps.length);
      commits.push(input);
      const imported = input.steps.map((row, index) => ({ ...row, id: `new-${index}`, step_order: input.insertion_index + index + 1 }));
      steps.push(...imported);
      return { ids: imported.map(({ id }) => id), created: imported.length };
    }
  };
  const ports = {
    '@hellotest/platform/backend/src/db': db,
    '@hellotest/testing/backend/services/testStep.service': testSteps,
    './automationAuthoringAdmission.service': createAuthoringAdmission({ db, obsDb })
  };
  const localRequire = createRequire(serviceFile);
  const module = { exports: {} };
  new Function('require', 'module', readFileSync(serviceFile, 'utf8'))(id => ports[id] || localRequire(id), module);
  return { service: module.exports, testCase, steps, commits, setBusy: action => { busy = action; } };
}

test('preview checks executable instructions and append persists the reviewed ordered sections once', async () => {
  const { service, testCase, steps, commits } = fixture();
  const preview = await service.preview(testCase, source);
  assert.equal(preview.ready, true);
  assert.match(preview.preview_key, /^[0-9a-f]{64}$/);
  assert.equal(steps.length, 1);
  assert.equal(commits.length, 0);

  const result = await service.append(testCase, source, preview.preview_key);
  assert.deepEqual(result.ids, ['new-0', 'new-1', 'new-2']);
  assert.equal(steps[0].action, 'Prepare checkout');
  assert.match(steps[2].automation_code, /"name": "Pay", "exact": true/);
  assert.match(steps[3].automation_code, /toHaveText\("Saved"\)/);
  await assert.rejects(service.append(testCase, source, preview.preview_key), { statusCode: 409, code: 'AUTOMATION_CODEGEN_PLAN_CHANGED' });
  assert.equal(commits.length, 1);
});

test('changed source, changed plan and active authoring invalidate import without writing', async () => {
  const { service, testCase, steps, commits, setBusy } = fixture();
  const { preview_key: key } = await service.preview(testCase, source);
  for (const action of ['test_case_recorder', 'generate']) {
    setBusy(action);
    await assert.rejects(service.append(testCase, source, key), { statusCode: 409, code: 'AUTOMATION_AUTHORING_BUSY' });
  }
  setBusy(null);
  await assert.rejects(service.append(testCase, source.replace('Saved', 'Complete'), key), { statusCode: 409 });
  steps[0].expected_result = 'Edited by another author';
  await assert.rejects(service.append(testCase, source, key), { statusCode: 409 });
  assert.equal(commits.length, 0);
});

test('unresolved source reports its line and only Web-compatible automation plans are admitted', async () => {
  const { service, testCase, commits } = fixture();
  const invalid = `await page.goto('https://store.test');\nawait page.evaluate(() => document.title);`;
  const preview = await service.preview(testCase, invalid);
  assert.equal(preview.ready, false);
  assert.deepEqual(preview.sections, []);
  assert.equal(preview.diagnostics[0].line, 2);
  assert.equal(preview.preview_key, undefined);
  await assert.rejects(service.append(testCase, invalid, 'key'), { statusCode: 422, code: 'AUTOMATION_CODEGEN_REVIEW_REQUIRED' });
  for (const candidate of [{ automated: 'no' }, { test_data_options: { automation_case_type: 'api' } }]) {
    await assert.rejects(service.preview({ ...testCase, ...candidate }, source), { statusCode: 422, code: 'AUTOMATION_CODEGEN_WEB_PLAN_REQUIRED' });
  }
  assert.equal(commits.length, 0);
});
