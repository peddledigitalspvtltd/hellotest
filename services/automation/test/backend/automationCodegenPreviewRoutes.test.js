const assert = require('node:assert/strict');
const test = require('node:test');
const Fastify = require('fastify');
const applications = require('@hellotest/platform/backend/public/applicationAccess');
const projects = require('@hellotest/platform/backend/public/projectAccess');
const validator = require('../../../platform/backend/src/plugins/validator');
const errorHandler = require('../../../platform/backend/src/plugins/errorHandler');
const { ROUTE_PERMISSIONS } = require('../../../platform/backend/src/security/permissions.catalog');
const codegen = require('../../backend/services/automationCodegenImport.service');
const registerRoutes = require('../../backend/routes/automationActivity.routes');

test('draft Codegen preview validates application scope and returns only compiler-reviewed sections', async t => {
  const app = Fastify();
  t.after(() => app.close());
  const scopes = [], permissions = [];
  const permissionCodes = ['testcase.create', 'testcase.view', 'automation.build', 'automation.code.view', 'step.manage'];
  let missingPermission;
  app.decorate('authenticate', async request => {
    if (request.headers.authorization !== 'Bearer fixture') throw Object.assign(new Error('Sign in'), { statusCode: 401 });
    request.user = { id: 'member' };
  });
  app.decorate('requirePermission', (code, scope) => async () => {
    permissions.push([code, scope.projectId]);
    if (code === missingPermission) throw Object.assign(new Error('Access denied'), { statusCode: 403 });
  });
  t.mock.method(applications, 'getAppType', async id => {
    if (id === 'app') return { id, project_id: 'project' };
    if (id === 'outside-app') return { id, project_id: 'other-project' };
    throw new Error('App type not found');
  });
  t.mock.method(projects, 'getProject', async (projectId, userId) => {
    scopes.push([projectId, userId]);
    if (projectId !== 'project') throw new Error('Access denied: You are not a member of this project');
  });
  const compile = t.mock.method(codegen, 'compileForPlan');
  await app.register(validator);
  await app.register(errorHandler);
  await app.register(registerRoutes);

  const source = `import { test, expect } from '@playwright/test';
  test('Review checkout', async ({page}) => {
    await page.goto('https://fixture.test/checkout');
    await page.getByRole('button', {name: 'Pay'}).click();
    await expect(page.getByRole('heading')).toHaveText('Paid');
  });`;
  const endpoint = '/automation/codegen/preview';
  assert.equal(ROUTE_PERMISSIONS.get('POST ' + endpoint), 'automation.build');
  const preview = (changes = {}, authorized = true) => app.inject({
    method: 'POST', url: endpoint, headers: authorized ? { authorization: 'Bearer fixture' } : {},
    payload: { app_type_id: 'app', automation_case_type: 'web', source, ...changes }
  });

  assert.equal((await preview({}, false)).statusCode, 401);
  assert.equal((await preview({ app_type_id: 'missing' })).statusCode, 404);
  assert.equal((await preview({ app_type_id: 'outside-app' })).statusCode, 403);
  assert.deepEqual(scopes.splice(0), [['other-project', 'member']]);
  assert.equal((await preview({ automation_case_type: 'android' })).statusCode, 400);
  assert.equal((await preview({ source: {} })).statusCode, 400);
  assert.deepEqual(permissions, []);
  for (const permission of permissionCodes) {
    missingPermission = permission;
    assert.equal((await preview()).statusCode, 403);
  }
  missingPermission = undefined;
  assert.equal(compile.mock.callCount(), 0, 'Denied and invalid requests never run the compiler');
  permissions.length = 0;
  scopes.length = 0;

  const result = await preview();
  assert.equal(result.statusCode, 200, result.body);
  assert.equal(result.headers['cache-control'], 'private, no-store');
  assert.deepEqual(scopes, [['project', 'member']]);
  assert.deepEqual(permissions, permissionCodes.map(code => [code, 'project']));
  const reviewed = result.json();
  assert.equal(reviewed.ready, true);
  assert.equal(reviewed.title, 'Review checkout');
  assert.equal(reviewed.start_url, 'https://fixture.test/checkout');
  assert.equal(reviewed.sections.length, 3);
  assert.equal(reviewed.preview_key, undefined);
  assert.deepEqual((await preview({ automation_case_type: 'unified' })).json(), reviewed);

  const rejected = await preview({ source: 'await page.evaluate(() => document.title);' });
  assert.equal(rejected.statusCode, 200);
  assert.equal(rejected.headers['cache-control'], 'private, no-store');
  assert.equal(rejected.json().ready, false);
  assert.deepEqual(rejected.json().sections, []);
  assert.equal(rejected.json().diagnostics[0].code, 'UNSUPPORTED_CODEGEN_SOURCE');
});
