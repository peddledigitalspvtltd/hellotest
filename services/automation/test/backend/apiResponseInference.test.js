const test = require('node:test');
const assert = require('node:assert/strict');

const load = async () => ({
  intake: await import('../../shared/apiSourceIntake.mjs'),
  inference: await import('../../shared/apiResponseInference.mjs'),
  validation: await import('../../shared/apiValidation.mjs')
});

const har = response => JSON.stringify({ log: { entries: [{ request: { method: 'GET', url: 'https://api.example.com/orders/42', headers: [] }, response }] } });
const json = body => ({ status: 200, content: { mimeType: 'application/json; charset=utf-8', text: JSON.stringify(body) } });

test('a HAR response becomes status, media-type and shape checks, never copied values', async () => {
  const { intake } = await load();
  const imported = intake.parseApiSourceIntake(har(json({ id: 'ord_91b2', total: 12.5, paid: true, lines: [{ sku: 'A', qty: 1 }, { sku: 'B', qty: 2 }], note: null })), { format: 'har' });
  const checks = imported.steps[0].api_request.validations;
  assert.deepEqual(checks.map(check => check.kind), ['status', 'header', 'json_schema']);
  assert.deepEqual(checks[1], { kind: 'header', target: 'content-type', operator: 'contains', expected: 'application/json' });
  const schema = JSON.parse(checks[2].expected);
  assert.deepEqual(schema.required, ['id', 'total', 'paid', 'lines', 'note']);
  assert.equal(schema.properties.total.type, 'number');
  assert.deepEqual(schema.properties.note, {}, 'a null only proves the key exists');
  assert.deepEqual(schema.properties.lines.items.required, ['sku', 'qty']);
  assert.ok(!JSON.stringify(checks).includes('ord_91b2') && !JSON.stringify(checks).includes('12.5'), 'no observed value leaks into an assertion');
  assert.match(imported.warnings.join(' '), /JSON-shape/);
});

test('the inferred schema accepts the response it came from and rejects a response that lost a field', async () => {
  const { inference } = await load();
  const Ajv = require('ajv');
  const body = { data: [{ id: 1, tags: ['a'] }, { id: 2, tags: [] }], page: { next: null } };
  const schema = inference.inferJsonSchema(body);
  const ajv = new Ajv({ strict: true });
  assert.equal(ajv.validate(schema, body), true);
  assert.equal(ajv.validate(schema, { data: [{ tags: [] }], page: {} }), false, 'a missing required field fails');
  assert.equal(ajv.validate(schema, { data: [{ id: 'x', tags: [] }], page: { next: 1 } }), false, 'a changed type fails');
  assert.equal(inference.inferJsonSchema({ __proto__x: 1, ['constructor']: 1 }), null, 'prototype keys are refused');
});

test('a non-JSON or unreadable response only asserts what is known', async () => {
  const { inference } = await load();
  assert.deepEqual(inference.observedResponseValidations({ status: 204 }), [{ kind: 'status', expected: '204' }]);
  assert.deepEqual(inference.observedResponseValidations({ status: 200, contentType: 'text/html; charset=utf-8', body: '<html>' }).map(check => check.kind), ['status', 'header']);
  assert.deepEqual(inference.observedResponseValidations({ status: 200, contentType: 'application/json', body: '{broken' }).map(check => check.kind), ['status', 'header']);
});

test('a Postman collection with one saved example and no tests asserts the example shape', async () => {
  const { intake } = await load();
  const collection = { info: { name: 'Orders' }, item: [{ name: 'Get order', request: { method: 'GET', url: 'https://api.example.com/orders/1' },
    response: [{ code: 200, header: [{ key: 'Content-Type', value: 'application/json' }], body: '{"id":7,"status":"open"}' }] }] };
  const checks = intake.parseApiSourceIntake(JSON.stringify(collection), { format: 'postman' }).steps[0].api_request.validations;
  assert.deepEqual(checks.map(check => check.kind), ['status', 'header', 'json_schema']);
  assert.deepEqual(JSON.parse(checks[2].expected).required, ['id', 'status']);
});

test('a created resource id feeds the later requests on that resource when the routes make it unmistakable', async () => {
  const { intake } = await load();
  const id = { type: 'string' };
  const resource = { type: 'object', properties: { id, name: { type: 'string' } }, required: ['id'] };
  const ok = status => ({ [status]: { description: 'ok', content: { 'application/json': { schema: resource } } } });
  const param = { name: 'petId', in: 'path', required: true, schema: id };
  const document = { openapi: '3.0.0', info: { title: 'Pets' }, servers: [{ url: 'https://api.example.com' }], paths: {
    '/pets/{petId}': { get: { summary: 'Get', parameters: [param], responses: ok('200') }, delete: { summary: 'Delete', parameters: [param], responses: { 204: { description: 'gone' } } } },
    '/pets': { post: { summary: 'Create', requestBody: { content: { 'application/json': { example: { name: 'Rex' } } } }, responses: ok('201') } } } };
  const steps = intake.parseApiSourceIntake(JSON.stringify(document)).steps;
  assert.deepEqual(steps.map(step => step.api_request.method), ['POST', 'GET', 'DELETE'], 'the producer runs first');
  const [capture] = steps[0].api_request.captures;
  assert.equal(capture.path, '$.id');
  assert.ok(steps[1].api_request.url.includes(`{${capture.parameter}}`) && steps[2].api_request.url.includes(`{${capture.parameter}}`));
  assert.match(steps[0].expected_result, /Capture \$\.id as @r\./);
  // A response whose only field is not an id for that path parameter is not linked: nothing is guessed.
  const unrelated = JSON.parse(JSON.stringify(document));
  unrelated.paths['/pets'].post.responses = { 201: { description: 'created', content: { 'application/json': { schema: { type: 'object', properties: { reference: id }, required: ['reference'] } } } } };
  assert.equal(intake.parseApiSourceIntake(JSON.stringify(unrelated)).steps.every(step => !step.api_request.captures.length), true);
});

test('JSON-path and header assertions keep their comparison in the generated code', async () => {
  const { validation } = await load();
  const code = check => validation.buildApiValidationAssertionCode(check, 'response1');
  assert.equal(code({ kind: 'json_path', target: '$.id', operator: 'exists' }), 'expect(readJsonPath(response1.body, "$.id")).toBeDefined();');
  assert.equal(code({ kind: 'json_path', target: '$.status', operator: 'ne', expected: 'closed' }), 'expect(readJsonPath(response1.body, "$.status")).not.toEqual("closed");');
  assert.equal(code({ kind: 'json_path', target: '$.total', operator: 'gte', expected: '10' }), 'expect(readJsonPath(response1.body, "$.total")).toBeGreaterThanOrEqual(10);');
  assert.equal(code({ kind: 'json_path', target: '$.name', expected: 'Rex' }), 'expect(readJsonPath(response1.body, "$.name")).toEqual("Rex");');
  assert.equal(code({ kind: 'header', target: 'Content-Type', operator: 'contains', expected: 'json' }), 'expect(response1.headers["content-type"]).toContain("json");');
  assert.equal(code({ kind: 'header', target: 'x-id', operator: 'exists' }), 'expect(response1.headers["x-id"]).toBeDefined();');
});
