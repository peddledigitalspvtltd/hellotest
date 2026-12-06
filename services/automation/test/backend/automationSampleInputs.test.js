const test = require('node:test');
const assert = require('node:assert/strict');
const { sampleTemplate, sampleInputs, missingBuildInputs } = require('../../backend/lib/build/automationBuildInputPreflight');
const { createBrowserParameterResolver } = require('../../backend/lib/parameters/automationBrowserParameters');

test('plain business fields get a generator template, as a tester would invent them', () => {
  const template = (reference, evidence = '') => sampleTemplate(reference, evidence);
  assert.match(template('t.role_name'), /^QA Record \{\{randomString:8\}\}$/);
  assert.match(template('t.roleName'), /^QA Record/);
  assert.equal(template('t.first_name'), 'Alex');
  assert.equal(template('t.last_name'), 'Morgan');
  assert.equal(template('t.full_name'), 'Alex Morgan');
  assert.match(template('t.email'), /^qa-\{\{randomString:10\}\}@example\.invalid$/);
  assert.match(template('t.contact_email'), /@example\.invalid$/);
  assert.match(template('t.phone_number'), /^555\{\{randomNumber:7\}\}$/);
  assert.match(template('t.description'), /Sample text/);
  assert.match(template('t.company_name'), /^QA Org/);
  assert.match(template('t.new_username', 'Create a user and enter @t.new_username'), /^qauser\{\{randomString:8\}\}$/);
});

test('credentials, sign-in identities and application identifiers are never invented', () => {
  for (const reference of ['t.password', 't.api_token', 't.otp_code', 't.card_number', 't.client_secret', 't.order_id', 't.sku', 't.product_key', 't.employee_code']) {
    assert.equal(sampleTemplate(reference), null, reference);
  }
  assert.equal(sampleTemplate('t.email', 'Sign in as @t.email'), null);
  assert.equal(sampleTemplate('t.user_name', 'Log in with @t.user_name'), null);
  assert.equal(sampleTemplate('t.customer_name', 'Search for the existing customer @t.customer_name'), null);
  assert.equal(sampleTemplate('t.role_name', 'Select the registered role @t.role_name'), null);
  assert.equal(sampleTemplate('t.favourite_colour'), null);
});

test('only the resolver\'s own missing list is considered, and run captures and protected names are skipped', () => {
  const steps = [{ action: 'Enter @t.role_name and @t.description, then sign in as @t.email', expected_result: '' }, { action: 'Open @t.order_id', expected_result: '' }];
  assert.deepEqual(sampleInputs({ missing: ['t.role_name', 't.description', 't.email', 't.order_id', 'r.token'], steps }),
    { 't.role_name': 'QA Record {{randomString:8}}', 't.description': 'Sample text for functional testing' });
  assert.deepEqual(sampleInputs({ missing: ['t.role_name'], steps, protectedNames: new Set(['t.role_name']) }), {});
  assert.deepEqual(sampleInputs({ missing: ['t.role_name'], steps, captured: new Set(['t.role_name']) }), {});
  assert.deepEqual(sampleInputs({ missing: [], steps }), {});
});

test('a generated value resolves like an authored one and the build no longer stops for it', () => {
  const steps = [{ id: 's1', action: 'Enter @t.role_name in the Name field', expected_result: 'The form accepts it' }, { id: 's2', action: 'Enter @t.description', expected_result: '' },
    { id: 's3', action: 'Type @t.order_id', expected_result: '' }];
  const bare = createBrowserParameterResolver({ testCase: {}, caseValues: {}, steps, materialize: true });
  const missing = bare.buildData({ steps }).missing_parameter_references;
  assert.deepEqual([...missing].sort(), ['t.description', 't.order_id', 't.role_name']);
  assert.equal(missingBuildInputs(steps, bare, { requireInteractiveSetup: true }).length, 3);
  const generated = sampleInputs({ missing, steps });
  assert.deepEqual(Object.keys(generated).sort(), ['t.description', 't.role_name']);
  const filled = createBrowserParameterResolver({ testCase: {}, caseValues: generated, steps, materialize: true });
  assert.match(filled.publicParameterValues['t.role_name'], /^QA Record [A-Za-z0-9]{8}$/);
  assert.equal(filled.publicParameterValues['t.description'], 'Sample text for functional testing');
  // Only the identifier the application owns still needs a person.
  assert.deepEqual(missingBuildInputs(steps, filled, { requireInteractiveSetup: true }).map(item => item.required_parameters), [['t.order_id']]);
  // Values the case supplies are never replaced.
  const authored = createBrowserParameterResolver({ testCase: {}, caseValues: { ...generated, 't.role_name': 'Auditor' }, steps, materialize: true });
  assert.equal(authored.publicParameterValues['t.role_name'], 'Auditor');
});
