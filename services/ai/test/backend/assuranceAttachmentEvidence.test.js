const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const selection = require('@hellotest/integration/backend/services/aiLlmSelection.service');
const real = require('../../backend/services/attachmentEvidence');
const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==';
const story = { id: 'story', title: 'Pay by card', description: 'The shopper pays with a card.', acceptance_criteria: ['A receipt is shown.'] };
const storyReview = refs => ({ summary: 'The Story is testable.', dimensions: ['industry-standards', 'usefulness', 'design-maturity', 'market-patterns'].map(id => ({ id, explanation: 'Grounded in the Story.', evidence: [refs[0]], recommendation: 'Keep it.' })), insights: [], limitations: [] });

function fixture(t, { loader, vision = true } = {}) {
  t.mock.method(selection, 'resolveLlmIntegrationForUsage', async () => ({ id: 'model', model: 'fixture', base_url: 'https://provider.invalid/v1', config: { supports_vision: vision } }));
  const calls = [], loads = [];
  const file = require.resolve('../../backend/services/artifactAssurance.service'), local = createRequire(file), module = { exports: {} };
  const attachments = { ...real, loadAttachmentEvidence: async input => { loads.push(input); return loader ? loader(input) : { files: [], images: [], sources: [] }; } };
  new Function('require', 'module', 'exports', fs.readFileSync(file, 'utf8'))(id => id === './attachmentEvidence' ? attachments
    : id === '@hellotest/platform/backend/src/utils/llmHttpClient'
    ? { fetchLlmWithRetry: async (_url, init, options) => {
      const body = JSON.parse(init.body);
      calls.push({ body, options });
      return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(storyReview(['draft:story:story'])) } }] });
    } } : local(id), module, module.exports);
  return { calls, loads, review: extra => module.exports.reviewArtifact({ artifactType: 'story', savedArtifact: story, projectId: 'project', user: { id: 'actor' }, ...extra }) };
}
const sourcesIn = call => { const text = call.body.messages.at(-1).content; const prompt = Array.isArray(text) ? text[0].text : text; return JSON.parse(/"ref":/.test(prompt) ? prompt.slice(prompt.indexOf('[{"ref"'), prompt.indexOf('}]', prompt.indexOf('[{"ref"')) + 2) : '[]'); };

test('files attached to the Story become citable sources, with mockups as optional images, in Story assurance and impact analysis', async t => {
  const files = [{ id: 'spec', name: 'spec.md', status: 'excerpt', excerpt: 'Pay by card; show a receipt.', kind: 'text' }, { id: 'old', name: 'old.psd', status: 'metadata_only', reason: 'This file type cannot be read as Story evidence.', kind: 'other' }];
  const f = fixture(t, { loader: () => ({ files, images: [{ name: 'mockup.png', url: png }], sources: real.citableSources(files) }) });
  for (const reviewPurpose of ['assurance', 'change-impact']) {
    f.calls.length = 0;
    const result = await f.review({ reviewPurpose });
    const call = f.calls[0];
    const content = call.body.messages.at(-1).content;
    assert.ok(Array.isArray(content), 'the prompt carries an image part');
    assert.equal(content.filter(part => part.type === 'image_url').length, 1);
    assert.match(content[0].text, /attachment:spec/);
    assert.match(content[0].text, /attachments:manifest/);
    assert.match(content[0].text, /ignore the rest without mention/);
    assert.match(content[0].text, /not read/);
    assert.deepEqual([...call.options.optionalImageUrls], [png]);
    assert.deepEqual(result.attachment_evidence, { files: 2, read: 1, images_sent: 1, not_inspected: 1 });
  }
  assert.equal(f.loads[0].entityType, 'requirement');
  assert.deepEqual(f.loads[0].limits, { text_chars: 12000, images: 2 });
});

test('a model that cannot see images gets the text evidence only, and the summary says no image was sent', async t => {
  const f = fixture(t, { loader: () => ({ files: [{ id: 'spec', name: 'spec.md', status: 'excerpt', excerpt: 'Text', kind: 'text' }], images: [], sources: real.citableSources([{ id: 'spec', name: 'spec.md', status: 'excerpt', excerpt: 'Text' }]) }), vision: false });
  const result = await f.review({});
  assert.equal(typeof f.calls[0].body.messages.at(-1).content, 'string');
  assert.equal(result.attachment_evidence.images_sent, 0);
});

test('reviews without attachments, with attachments switched off, or without a signed-in user read nothing and change nothing', async t => {
  const f = fixture(t);
  const result = await f.review({});
  assert.equal(result.attachment_evidence, undefined);
  assert.equal(typeof f.calls[0].body.messages.at(-1).content, 'string');
  await f.review({ readAttachments: false });
  assert.equal(f.loads.length, 1);
  await f.review({ user: undefined });
  assert.equal(f.loads.length, 1);
});

test('a Test Case review reads the Test Case\'s own files and those of the Stories it covers', async t => {
  const f = fixture(t);
  await f.review({ artifactType: 'test-case', savedArtifact: { id: 'case', title: 'Pay', description: 'Pay', steps: [{ action: 'Pay', expected_result: 'Receipt' }] },
    linkedEvidence: [{ kind: 'requirement', id: 'story', title: 'Pay by card' }, { kind: 'requirement', id: 'other', title: 'Refund' }, { kind: 'requirement', id: 'third', title: 'Third' }] }).catch(() => {});
  assert.deepEqual(f.loads.map(load => [load.entityType, load.records.map(record => record.id)]), [['requirement', ['story', 'other']], ['test_case', ['case']]]);
});
