const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const test = require('node:test');
const { validateNativeArtifactOutput } = require('../../../platform/backend/src/utils/aiGenerationContracts');
const { expandManagedInstructions } = require('../../../platform/backend/test/helpers/managedInstructions');

const png = size => {
  const body = Buffer.alloc(33 - 16);
  body.writeUInt32BE(size, 0); body.writeUInt32BE(size, 4);
  return `data:image/png;base64,${Buffer.concat([Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'), body, Buffer.alloc(40)]).toString('base64')}`;
};
const authored = { name: 'Typed.png', url: png(50) };
const mockup = { name: 'checkout-mockup.png', url: png(60) };
const frame = { name: 'walkthrough.mp4 @00:05', url: png(61) };
const appType = { id: 'app', project_id: 'project', name: 'Shop', type: 'web' };
const story = { id: 'story', project_id: 'project', title: 'Pay by card', description: 'The shopper pays with a card.', acceptance_criteria: ['A receipt is shown.'] };
const nativeCase = () => ({ title: 'Pay by card', description: 'Pay and see the receipt.', priority: 3, test_case_type: 'functional', parameter_values: {}, authoring_mode: 'structured', requirement_refs: ['R1'],
  steps: [{ step_type: 'web', action: 'Pay with a card', expected_result: 'A receipt is shown' }] });

function fixture({ vision = true, reader } = {}) {
  const calls = [], readerCalls = [];
  const integration = { id: 'llm', name: 'LLM', type: 'llm', is_active: true, model: 'fixture', base_url: 'https://provider.invalid/v1', config: { supports_vision: vision } };
  const overrides = {
    'aiLlmSelection.service': { resolveLlmIntegrationForUsage: async () => integration },
    'aiKnowledge.service': { buildKnowledgeContextPackage: async () => ({ knowledge: [] }) },
    'testCase.service': {},
    'aiAttachmentAccess.service': { referenceIds: values => values || [] },
    'dropdownCatalog.service': { getField: async () => ({ default_value: 'functional', options: [{ value: 'functional', active: true }] }) },
    db: { prepare: () => ({ get: async () => ({ id: 'user', status: 'active', is_workspace_admin: false }) }) },
    attachmentEvidence: { ...require('../../../ai/backend/services/attachmentEvidence'), loadAttachmentEvidence: async input => {
      readerCalls.push(input);
      const images = [];
      let files = [];
      try { files = reader ? reader({ ...input, onImages: found => images.push(...found) }) : []; } catch { files = []; images.length = 0; }
      return { files, images, sources: [], guidance: 'Use a file only when it matches the record; ignore the rest without mention.', limitations: [] };
    } },
    llmHttpClient: { fetchLlmWithRetry: async (url, init, policy) => {
      calls.push({ body: JSON.parse(init.body), policy });
      validateNativeArtifactOutput('ai.test_case.design', { testCases: [nativeCase()] }, { testCaseTypes: ['functional'] });
      return Response.json({ choices: [{ message: { content: JSON.stringify({ testCases: [nativeCase()] }) } }] });
    } }
  };
  const filename = path.resolve(__dirname, '../../backend/services/requirementDesign.service.js'), localRequire = createRequire(filename), module = { exports: {} };
  new Function('require', 'module', 'exports', fs.readFileSync(filename, 'utf8'))(id => overrides[path.basename(id)] || localRequire(id), module, module.exports);
  return { service: module.exports, calls, readerCalls };
}
const userContent = call => call.body.messages.find(message => message.role === 'user').content;
const prompt = call => { const content = userContent(call); return JSON.parse(Array.isArray(content) ? content.find(part => part.type === 'text').text : content); };
const imageUrls = call => (Array.isArray(userContent(call)) ? userContent(call) : []).filter(part => part.type === 'image_url').map(part => part.image_url.url);

test('files attached to the Story reach generation: text as evidence, mockups and frames as images after the author\'s own', async () => {
  const records = [{ name: 'spec.md', status: 'excerpt', excerpt: 'Pay with a card, then show a receipt.' }, { name: 'checkout-mockup.png', status: 'attached', image_index: 0 }, { name: 'unrelated.docx', status: 'metadata_only', reason: 'No readable text was found in this file.' }];
  const f = fixture({ reader: input => { input.onImages([mockup, frame]); return records; } });
  await f.service.previewRequirementsTestCases({ appType, requirements: [story], user_id: 'user', images: [authored] });
  assert.equal(f.readerCalls.length, 1);
  assert.equal(f.readerCalls[0].records[0].id, 'story');
  assert.equal(f.readerCalls[0].projectId, 'project');
  assert.equal(f.readerCalls[0].vision, true);
  const call = f.calls[0], task = prompt(call);
  assert.deepEqual(imageUrls(call), [authored.url, mockup.url, frame.url]);
  assert.deepEqual(task.reference_images, [{ name: 'Typed.png' }, { name: 'checkout-mockup.png', source: 'story_attachment' }, { name: 'walkthrough.mp4 @00:05', source: 'story_attachment' }]);
  assert.deepEqual(task.supporting_evidence.story_attachments, records);
  assert.match(task.supporting_evidence.context_provenance, /ignore the rest without mention/);
  assert.doesNotMatch(JSON.stringify(task), /data:image|base64/);
  // Images read from the Story are already retained files: only the author's image is copied into project evidence.
  assert.deepEqual([...call.policy.retainedImageUrls], [mockup.url, frame.url]);
});

test('Story pictures are not the author\'s image-only request', async () => {
  const f = fixture({ reader: input => { input.onImages([mockup]); return [{ name: 'checkout-mockup.png', status: 'attached' }]; } });
  await f.service.previewRequirementsTestCases({ appType, requirements: [story], user_id: 'user' });
  const system = expandManagedInstructions(f.calls[0].body.messages.find(message => message.role === 'system').content);
  assert.doesNotMatch(system, /No written (?:test brief was|authoring instructions were) supplied/);
  assert.deepEqual(imageUrls(f.calls[0]), [mockup.url]);
});

test('a model without image support is told so before any file is opened', async () => {
  const f = fixture({ vision: false, reader: () => [{ name: 'checkout-mockup.png', status: 'metadata_only', reason: 'The selected model cannot read images.' }] });
  await f.service.previewRequirementsTestCases({ appType, requirements: [story], user_id: 'user' });
  assert.equal(f.readerCalls[0].vision, false);
  assert.deepEqual(imageUrls(f.calls[0]), []);
  assert.equal(prompt(f.calls[0]).supporting_evidence.story_attachments[0].reason, 'The selected model cannot read images.');
});

test('Story images never exceed the request\'s image allowance and never displace the author\'s', async () => {
  const many = Array.from({ length: 8 }, (_, index) => ({ name: `s${index}.png`, url: png(70 + index) }));
  const f = fixture({ reader: input => { input.onImages(many); return [{ name: 'many.zip', status: 'archive' }]; } });
  await f.service.previewRequirementsTestCases({ appType, requirements: [story], user_id: 'user', images: [authored, { name: 'Second.png', url: png(51) }] });
  const urls = imageUrls(f.calls[0]);
  assert.ok(urls.length <= 6);
  assert.deepEqual(urls.slice(0, 2), [authored.url, png(51)]);
});

test('an unreadable attachment narrows the evidence and never fails generation', async () => {
  const f = fixture({ reader: () => { throw new Error('storage unavailable'); } });
  const result = await f.service.previewRequirementsTestCases({ appType, requirements: [story], user_id: 'user' });
  assert.equal(result.cases.length, 1);
  assert.equal(prompt(f.calls[0]).supporting_evidence, undefined);
});

test('a caller that already read the files is not read again, and oversized evidence is trimmed instead of dropped', async () => {
  const long = 'Requirement sentence about the payment form. '.repeat(1800);
  const supporting_evidence = { story_api_contracts: [{ method: 'POST', path: '/pay' }], story_attachments: [{ name: 'a.md', status: 'excerpt', excerpt: long }, { name: 'b.md', status: 'excerpt', excerpt: long }] };
  assert.ok(Buffer.byteLength(JSON.stringify(supporting_evidence)) > 64 * 1024);
  const f = fixture();
  await f.service.previewRequirementsTestCases({ appType, requirements: [story], user_id: 'user', supporting_evidence, story_evidence_images: [mockup], read_story_attachments: false });
  assert.equal(f.readerCalls.length, 0);
  const task = prompt(f.calls[0]);
  assert.deepEqual(task.supporting_evidence.story_api_contracts, [{ method: 'POST', path: '/pay' }]);
  assert.equal(task.supporting_evidence.story_attachments.every(file => file.excerpt_truncated === true), true);
  assert.ok(Buffer.byteLength(JSON.stringify(task.supporting_evidence)) <= 64 * 1024);
  assert.deepEqual(imageUrls(f.calls[0]), [mockup.url]);
});

test('Story files are not read when no signed-in user is known', async () => {
  const f = fixture({ reader: () => [{ name: 'spec.md', status: 'excerpt', excerpt: 'x' }] });
  await f.service.previewRequirementsTestCases({ appType, requirements: [story] });
  assert.equal(f.readerCalls.length, 0);
});
