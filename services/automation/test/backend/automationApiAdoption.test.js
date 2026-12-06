const test = require('node:test');
const assert = require('node:assert/strict');
const { generateApiSection, wasAdopted } = require('../../backend/lib/build/automationApiProgram');

const privateScope = { parameterValues: {}, references: {}, availability: {}, assertArguments: () => {} };
const reviewed = { method: 'GET', url: 'https://api.fixture/orders/1', validations: [{ kind: 'status', expected: '200' }], captures: [{ path: '$.id', parameter: '@r.order' }] };
const step = overrides => ({ id: 'order', step_order: 1, step_type: 'api', action: 'GET https://api.fixture/orders/1', expected_result: 'HTTP 200', api_request: reviewed, ...overrides });
const harness = ({ normalizeFails = 0, modelRequest } = {}) => {
  const calls = { model: 0, normalize: 0 };
  let remaining = normalizeFails;
  return { calls, options: {
    startUrl: '', brief: '', context: {}, authoredFlow: [], privateScope, earlierCaptures: [],
    complete: async () => { calls.model++; return JSON.stringify({ summary: 'model', steps: [{ step_id: 'order', step_type: 'api', api_request: modelRequest }] }); },
    parse: JSON.parse, validate: () => [], redact: value => value, guard: async () => {},
    normalize: async proposal => {
      calls.normalize++;
      if (remaining-- > 0) throw Object.assign(new Error('Preserve the authored HTTP 200 response assertion.'), { code: 'AUTOMATION_API_INTENT_MISMATCH', statusCode: 422 });
      const { step_id, step_type, api_request } = proposal.steps[0];
      return { updates: [{ step: { id: step_id }, step_type, api_request }] };
    }
  } };
};

test('a complete reviewed API contract is adopted without asking the model', async () => {
  const { calls, options } = harness();
  const update = await generateApiSection({ ...options, step: step() });
  assert.equal(calls.model, 0);
  assert.equal(wasAdopted(update), true);
  assert.equal(update.api_request.url, 'https://api.fixture/orders/1');
  assert.deepEqual(update.api_request.captures, [{ path: '$.id', parameter: '@r.order' }]);
  assert.equal(update.automation_code, null);
});

test('a contract the build rules reject goes to the model with the reason, not into the plan', async () => {
  const sent = [];
  const { calls, options } = harness({ normalizeFails: 1, modelRequest: { ...reviewed, validations: [{ kind: 'status', expected: '200' }] } });
  const update = await generateApiSection({ ...options, step: step(), complete: async request => { sent.push(JSON.parse(request.prompt)); return JSON.stringify({ summary: 'model', steps: [{ step_id: 'order', step_type: 'api', api_request: reviewed }] }); } });
  assert.equal(sent.length, 1);
  assert.match(sent[0].feedback, /was not adopted as written: Preserve the authored HTTP 200/);
  assert.equal(wasAdopted(update), false);
  assert.equal(calls.normalize, 2);
});

test('a request with no response assertion is never adopted: the model or reviewer must supply them', async () => {
  const { calls, options } = harness({ modelRequest: reviewed });
  const update = await generateApiSection({ ...options, step: step({ api_request: { method: 'GET', url: 'https://api.fixture/orders/1' } }) });
  assert.equal(calls.model, 1);
  assert.equal(wasAdopted(update), false);
});
