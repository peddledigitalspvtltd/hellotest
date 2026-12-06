const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');

const pixel = (size) => { const body = Buffer.alloc(17); body.writeUInt32BE(size, 0); body.writeUInt32BE(size, 4);
  return `data:image/png;base64,${Buffer.concat([Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'), body, Buffer.alloc(40)]).toString('base64')}`; };
const execution = { id: 'run', app_type_id: 'app', project_id: 'project', case_snapshots: [{ test_case_id: 'case', test_case_title: 'Pay by card' }],
  step_snapshots: [1, 2, 3, 4, 5].map(order => ({ test_case_id: 'case', snapshot_step_id: `s${order}`, step_order: order, action: `Action ${order}`, expected_result: 'Works' })) };
const logs = { stepStatuses: { s1: 'passed', s2: 'failed', s3: 'failed', s4: 'failed', s5: 'failed' },
  stepEvidence: { s1: { dataUrl: pixel(10) }, s2: { dataUrl: pixel(11) }, s3: { dataUrl: pixel(12) }, s4: { dataUrl: pixel(13) }, s5: { dataUrl: 'data:text/plain;base64,AAAA' } } };

function load({ vision = true, logsValue = logs } = {}) {
  const calls = [], saved = [];
  const overrides = {
    'aiLlmSelection.service': { resolveLlmIntegrationForUsage: async () => ({ id: 'model', name: 'Model', model: 'fixture', api_key: 'k', base_url: 'https://provider.invalid/v1', is_active: true, config: { supports_vision: vision } }) },
    'executionResult.service': { findLatestExecutionResult: async () => ({ status: 'failed', logs: JSON.stringify(logsValue) }), upsertExecutionResult: async input => { saved.push(input); return { id: 'result' }; } },
    llmHttpClient: { fetchLlmWithRetry: async (_url, init, options) => { calls.push({ body: JSON.parse(init.body), options }); return Response.json({ choices: [{ message: { content: 'The payment button never became enabled.' } }] }); } }
  };
  const filename = path.resolve(__dirname, '../../backend/services/executionAiAnalysis.service.js'), localRequire = createRequire(filename), module = { exports: {} };
  new Function('require', 'module', 'exports', fs.readFileSync(filename, 'utf8'))(id => overrides[path.basename(id)] || localRequire(id), module, module.exports);
  return { service: module.exports, calls, saved };
}

test('the Failure Analyst sees the screenshots of the first failed steps, as optional evidence with their step identity', async () => {
  const f = load();
  const result = await f.service.analyzeExecutionCase({ execution, testCaseId: 'case', requestedBy: 'user' });
  assert.equal(result.recorded, true);
  const content = f.calls[0].body.messages.at(-1).content;
  assert.ok(Array.isArray(content));
  const images = content.filter(part => part.type === 'image_url').map(part => part.image_url.url);
  assert.deepEqual(images, [pixel(11), pixel(12), pixel(13)], 'three failed steps, in order; an unsupported file is ignored');
  const prompt = JSON.parse(content[0].text.slice(content[0].text.indexOf('{', content[0].text.indexOf('"reviewer_request"') - 1)));
  assert.deepEqual(prompt.attached_images.images.map(image => [image.index, image.step_id]), [[0, 's2'], [1, 's3'], [2, 's4']]);
  assert.match(prompt.attached_images.images[0].name, /Step 2 \(failed\) screenshot/);
  assert.deepEqual([...f.calls[0].options.optionalImageUrls], images);
});

test('a model without image support, or a case with no failure screenshots, is analysed from the text alone', async () => {
  const blind = load({ vision: false });
  await blind.service.analyzeExecutionCase({ execution, testCaseId: 'case', requestedBy: 'user' });
  assert.equal(typeof blind.calls[0].body.messages.at(-1).content, 'string');
  const none = load({ logsValue: { stepStatuses: { s1: 'passed' }, stepEvidence: { s1: { dataUrl: pixel(10) } } } });
  await none.service.analyzeExecutionCase({ execution, testCaseId: 'case', requestedBy: 'user' });
  assert.equal(typeof none.calls[0].body.messages.at(-1).content, 'string');
  assert.doesNotMatch(none.calls[0].body.messages.at(-1).content, /attached_images/);
});
