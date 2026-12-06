const test = require('node:test');
const assert = require('node:assert/strict');
const evidence = require('../../backend/services/attachmentEvidence');
const reader = require('../../backend/services/storyAttachmentContext');
const png = size => { const body = Buffer.alloc(17); body.writeUInt32BE(size, 0); body.writeUInt32BE(size, 4); return `data:image/png;base64,${Buffer.concat([Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'), body, Buffer.alloc(40)]).toString('base64')}`; };

test('readable files become citable sources and everything else is one manifest row, so a file can only add evidence', () => {
  const files = [
    { id: 'a', name: 'spec.md', status: 'excerpt', excerpt: 'Pay by card.', excerpt_truncated: true, kind: 'text' },
    { id: 'zip', name: 'notes.txt', container: 'pack.zip', status: 'excerpt', excerpt: 'Inside a zip.', kind: 'text' },
    { id: 'zip', name: 'other.txt', container: 'pack.zip', status: 'excerpt', excerpt: 'Second member.', kind: 'text' },
    { id: 'b', name: 'mockup.png', status: 'attached', image_index: 0, kind: 'image' },
    { id: 'c', name: 'brand.psd', status: 'metadata_only', reason: 'This file type cannot be read as Story evidence.', kind: 'other' }
  ];
  const sources = evidence.citableSources(files);
  assert.deepEqual(sources.map(source => source.ref).slice(0, 1), ['attachment:a']);
  assert.equal(new Set(sources.map(source => source.ref)).size, sources.length, 'archive members never share a reference');
  assert.deepEqual(sources[0].content, { text: 'Pay by card.', truncated: true });
  const manifest = sources.at(-1);
  assert.equal(manifest.ref, 'attachments:manifest');
  assert.deepEqual(manifest.content.files.map(file => [file.name, file.status]), [['mockup.png', 'attached'], ['brand.psd', 'metadata_only']]);
  assert.equal(evidence.citableSources([]).length, 0);
});

test('a failure to read attachments is never a failure of the feature, but cancellation is respected', async t => {
  const failing = t.mock.method(reader, 'readStoryAttachments', async () => { throw new Error('storage unavailable'); });
  const result = await evidence.loadAttachmentEvidence({ records: [{ id: 'story' }], projectId: 'project', user: { id: 'u' } });
  assert.deepEqual([result.files, result.images, result.sources], [[], [], []]);
  assert.equal(failing.mock.callCount(), 1);
  const controller = new AbortController();
  controller.abort();
  t.mock.method(reader, 'readStoryAttachments', async () => { throw Object.assign(new Error('Cancelled.'), { name: 'AbortError' }); });
  await assert.rejects(evidence.loadAttachmentEvidence({ records: [{ id: 'story' }], projectId: 'project', user: { id: 'u' }, signal: controller.signal }), { name: 'AbortError' });
});

test('nothing is read without a record, a project or a signed-in user', async t => {
  const read = t.mock.method(reader, 'readStoryAttachments', async () => []);
  for (const input of [{ records: [], projectId: 'p', user: { id: 'u' } }, { records: [{ id: 's' }], user: { id: 'u' } }, { records: [{ id: 's' }], projectId: 'p' }]) {
    assert.deepEqual((await evidence.loadAttachmentEvidence(input)).files, []);
  }
  assert.equal(read.mock.callCount(), 0);
});

test('at most three records are read and their images share four slots', async t => {
  const calls = [];
  t.mock.method(reader, 'readStoryAttachments', async input => { calls.push(input.storyId); input.onImages([{ name: 'a', url: png(10) }, { name: 'b', url: png(11) }, { name: 'c', url: png(12) }]); return [{ id: input.storyId, name: 'x.md', status: 'excerpt', excerpt: 'x', kind: 'text' }]; });
  const result = await evidence.loadAttachmentEvidence({ entityType: 'test_case', records: ['1', '2', '3', '4'].map(id => ({ id })), projectId: 'p', user: { id: 'u' } });
  assert.deepEqual(calls, ['1', '2', '3']);
  assert.equal(result.images.length, 4);
});

test('optional images never displace the author\'s and stay within the request allowance', () => {
  const authored = [{ name: 'mine.png', url: png(20) }];
  const fitted = evidence.fitOptionalImages([1, 2, 3, 4, 5, 6].map(index => ({ name: `s${index}.png`, url: png(100 + index) })), authored);
  assert.equal(fitted.length, 5);
  assert.ok(fitted.every(image => image.source === 'attachment'));
  assert.deepEqual(evidence.fitOptionalImages([{ name: 'huge', url: png(5) + 'A'.repeat(2_000_000) }], []), []);
  assert.deepEqual(evidence.fitOptionalImages(undefined, authored), []);
  assert.deepEqual(evidence.fitOptionalImages([{ name: 'x', url: 'data:text/plain;base64,AAAA' }], []), []);
});
