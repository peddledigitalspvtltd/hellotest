const test = require('node:test');
const assert = require('node:assert/strict');
const Ajv = require('ajv');
const read = async document => (await import('../../shared/apiSourceIntake.mjs')).parseApiSourceIntake(JSON.stringify(document));

function fixture() {
  return {
    openapi: '3.1.0', info: { title: 'Orders' }, servers: [{ url: 'https://api.example.test/v1' }],
    paths: {
      '/orders/{orderId}': { get: {
        operationId: 'readOrder', parameters: [{ name: 'orderId', in: 'path', schema: { type: 'string' } }, { name: 'reference', in: 'query', schema: { type: 'string' } }],
        responses: { 200: { description: 'Fetched' } }
      } },
      '/orders': { post: {
        operationId: 'createOrder', requestBody: { content: { 'application/json': { schema: { type: 'object', required: ['name', 'kind'], properties: { name: { type: 'string' }, kind: { type: 'string', const: 'sample' } } } } } },
        responses: { 201: {
          description: 'Order created', content: { 'application/json': { schema: { $ref: '#/components/schemas/Order' } } },
          links: { Fetch: { operationId: 'readOrder', parameters: { orderId: '$response.body#/id', 'query.reference': '$response.body#/id' } } }
        } }
      } }
    },
    components: { schemas: { Order: { type: 'object', required: ['id'], properties: { id: { type: 'string', minLength: 1 } } } } }
  };
}

test('OpenAPI links schedule the producer first and expose one shared capture with a portable response assertion', async () => {
  const result = await read(fixture());
  const [create, readOrder] = result.steps;
  assert.deepEqual(result.steps.map(step => step.action), ['Create Order','Read Order']);
  assert.deepEqual(JSON.parse(create.api_request.body), { name: 'QA sample', kind: 'sample' });
  assert.match(create.expected_result, /documented response JSON Schema.*Capture \$\.id as @r\./);
  const schema = JSON.parse(create.api_request.validations.find(value => value.kind === 'json_schema').expected);
  const validate = new Ajv({ strict: true }).compile(schema);
  assert.equal(validate({ id: 'ok' }), true);
  assert.equal(validate({ id: 7 }), false);
  const [capture] = create.api_request.captures;
  assert.equal(create.api_request.captures.length, 1);
  assert.equal(capture.path, '$.id');
  assert.equal(readOrder.api_request.url, `https://api.example.test/v1/orders/{${capture.parameter}}`);
  assert.deepEqual(readOrder.api_request.query_params, [{ key: 'reference', value: capture.parameter }]);
  assert.deepEqual(result.parameter_values, {});
});

test('unsupported constraints, ambiguous Links and unprovided prerequisites remain reviewable', async () => {
  const document = fixture();
  document.components.schemas.Order.properties.id.format = 'uuid';
  document.paths['/orders'].post.requestBody.content['application/json'].schema.required.push('accountId');
  document.paths['/orders'].post.requestBody.content['application/json'].schema.properties.accountId = { type:'string' };
  const response = document.paths['/orders'].post.responses[201];
  response.links.Conflicting = { operationId: 'readOrder', parameters: { orderId: '$response.body#/alternate' } };
  const result = await read(document);
  assert.deepEqual(result.steps.map(step => step.api_request.method), ['GET','POST']);
  assert.deepEqual(result.steps[1].api_request.validations, [{kind:'status',expected:'201'}]);
  assert.deepEqual(result.steps[1].api_request.captures, []);
  assert.match(result.steps[1].api_request.body, /^@t\.request_body/);
  assert.ok(result.warnings.some(value => /response schema needs review/.test(value)));
  assert.ok(result.warnings.some(value => /response Link needs review/.test(value)));
});

test('explicit path bindings encode one segment and fail before transmission for invalid values or placement', async () => {
  const { expandApiPathParameters: expand } = await import('../../shared/apiPathParameters.mjs');
  assert.equal(expand('https://api.example.test/x/{@r.value}/one?fixed=1', () => 'x/y?z#@t.a'), 'https://api.example.test/x/x%2Fy%3Fz%23%40t.a/one?fixed=1');
  for (const invalid of ['', '..', '.', '@r.value']) assert.throws(() => expand('/x/{@r.value}', () => invalid), /requires a valid value/);
  for (const invalid of ['https://{@r.value}/x', '/x?query={@r.value}', '/prefix-{@r.value}']) assert.throws(() => expand(invalid, () => 'ok'), /complete URL path segment/);
});

test('HAR imports link only unique same-origin opaque identifiers from completed responses', async () => {
  const id = 'b617244b-7631-47e3-a949-c8ec56c1f116';
  const base = 'https://api.example.test';
  const observed = response => ({status:201,content:{mimeType:'application/json',text:JSON.stringify(response)}});
  const result = await read({log:{entries:[
    {request:{method:'POST',url:base+'/orders'},response:observed({orderId:id,accessToken:'private-secret'})},
    {request:{method:'GET',url:`${base}/orders/${id}`,queryString:[{name:'orderId',value:id}]},response:{status:200}},
    {request:{method:'GET',url:`https://another.example.test/orders/${id}`},response:{status:200}}
  ]}});
  const [output] = result.steps[0].api_request.captures;
  assert.deepEqual(result.steps.slice(0,2).map(step=>step.action),['Submit orders','Read orders']);
  assert.equal(output.path,'$.orderId');
  assert.equal(result.steps[1].api_request.url,`${base}/orders/{${output.parameter}}`);
  assert.deepEqual(result.steps[1].api_request.query_params,[{key:'orderId',value:output.parameter}]);
  assert.equal(result.steps[2].api_request.url,`https://another.example.test/orders/${id}`);
  assert.doesNotMatch(JSON.stringify(result),/private-secret/);
  const ambiguous = await read({log:{entries:[
    {request:{method:'POST',url:base+'/orders'},response:observed({orderId:id,otherId:id})},
    {request:{method:'GET',url:`${base}/orders/${id}`},response:{status:200}}
  ]}});
  assert.deepEqual(ambiguous.steps[0].api_request.captures,[]);
  assert.equal(ambiguous.steps[1].api_request.url,`${base}/orders/${id}`);
});
