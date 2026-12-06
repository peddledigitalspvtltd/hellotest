const test = require('node:test');
const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const { spawnSync } = require('node:child_process');
const { deflateRawSync } = require('node:zlib');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const bundle = require('../../backend/services/storyEvidenceBundle');
const reader = require('../../backend/services/storyAttachmentContext');

const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = buffer => { let c = 0xffffffff; for (const byte of buffer) c = crcTable[(c ^ byte) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
/** A real zip: local headers, central directory and end record. `declared` lets a test lie about a member's size. */
function makeZip(entries, { encrypted = false } = {}) {
  const locals = [], central = [];
  let offset = 0;
  for (const { name, data, store, declared } of entries) {
    const raw = Buffer.from(data), packed = store ? raw : deflateRawSync(raw), nameBytes = Buffer.from(name), method = store ? 0 : 8, flags = encrypted ? 1 : 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(flags, 6); local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc32(raw), 14); local.writeUInt32LE(packed.length, 18); local.writeUInt32LE(raw.length, 22); local.writeUInt16LE(nameBytes.length, 26);
    locals.push(local, nameBytes, packed);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0); entry.writeUInt16LE(20, 4); entry.writeUInt16LE(20, 6); entry.writeUInt16LE(flags, 8); entry.writeUInt16LE(method, 10);
    entry.writeUInt32LE(crc32(raw), 16); entry.writeUInt32LE(packed.length, 20); entry.writeUInt32LE(declared ?? raw.length, 24); entry.writeUInt16LE(nameBytes.length, 28); entry.writeUInt32LE(offset, 42);
    central.push(entry, nameBytes);
    offset += 30 + nameBytes.length + packed.length;
  }
  const directory = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

const story = { id: 'story', title: 'Checkout payment form', description: 'The shopper pays with a card and sees a receipt.', acceptance_criteria: ['Card number is validated'] };
const permit = { getOptionalEvidenceAccess: async () => ({ 'requirement.view': true, 'attachment.view': true }) };
const rows = files => ({ prepare: () => ({ all: async () => files.map((file, index) => ({ id: `file-${index}`, story_id: 'story', file_name: file.name, mime_type: file.mime || null, size_bytes: file.data.length })) }) });
const downloads = (files, row = {}) => ({ download: async ({ id }) => ({ row: { project_id: 'project', entity_type: 'requirement', entity_id: 'story', checksum_sha256: 'sum', ...row }, stream: Readable.from([files[Number(id.split('-')[1])].data]) }) });
const noTools = { scale: async () => null, frames: async () => null };
const run = (files, extra = {}) => bundle.buildStoryEvidence({ stories: [story], projectId: 'project', user: { id: 'u' }, deps: { access: permit, db: rows(files), attachments: downloads(files), tools: noTools, extractDocument: async () => null, ...extra.deps }, ...extra.options });
const png = size => { const header = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'); const body = Buffer.alloc(33 - 16); body.writeUInt32BE(size, 0); body.writeUInt32BE(size, 4); return Buffer.concat([header, body, Buffer.alloc(40)]); };

test('compressText removes markup noise, repeated lines and keeps head and tail when over budget', () => {
  const packed = bundle.compressText('  Title  \r\n\r\n\r\nrow one\nrow one\nrow   two\u0000\n', 100);
  assert.equal(packed.text, 'Title\n\nrow one\nrow two');
  const long = bundle.compressText(Array.from({ length: 400 }, (_, index) => `line ${index}`).join('\n'), 300);
  assert.equal(long.truncated, true);
  assert.match(long.text, /^line 0\n/);
  assert.match(long.text, /characters omitted/);
  assert.match(long.text, /line 399$/);
});

test('the text budget is shared fairly: short files stay whole and long files split what is left', () => {
  assert.deepEqual(bundle.allocate([100, 5000, 5000], 3000), [100, 1450, 1450]);
  assert.deepEqual(bundle.allocate([10, 20], 1000), [10, 20]);
});

test('zip reader lists members, skips unsafe or hidden names, and refuses encrypted or oversized members', () => {
  const zip = makeZip([{ name: 'spec/flow.md', data: '# Flow' }, { name: '../evil.txt', data: 'x' }, { name: '__MACOSX/._flow.md', data: 'x' }, { name: '.hidden', data: 'x' }, { name: 'big.txt', data: 'tiny', declared: 999_999_999 }]);
  const opened = bundle.openZip(zip);
  assert.deepEqual(opened.entries.map(entry => entry.name), ['spec/flow.md']);
  assert.equal(opened.read(opened.entries[0]).toString(), '# Flow');
  assert.match(opened.skipped[0].reason, /larger than the archive read limit/);
  assert.equal(bundle.openZip(makeZip([{ name: 'a.txt', data: 'a' }], { encrypted: true })).skipped[0].reason, 'The file is password protected.');
  assert.equal(bundle.openZip(Buffer.from('not a zip at all, just text')), null);
});

test('a lying member size never inflates past the declared size', () => {
  const zip = makeZip([{ name: 'bomb.txt', data: 'A'.repeat(50_000), declared: 100 }]);
  const opened = bundle.openZip(zip);
  assert.throws(() => opened.read(opened.entries[0]));
});

test('Word, PowerPoint and Excel files are read as text', () => {
  const docx = makeZip([{ name: 'word/document.xml', data: '<w:document><w:p><w:r><w:t>Pay by card</w:t></w:r></w:p><w:p><w:r><w:t>Show a receipt &amp; email</w:t></w:r></w:p></w:document>' }]);
  assert.equal(bundle.officeText(docx, 'docx').trim(), 'Pay by card\nShow a receipt & email');
  const pptx = makeZip([{ name: 'ppt/slides/slide2.xml', data: '<a:t>Receipt</a:t>' }, { name: 'ppt/slides/slide1.xml', data: '<a:t>Card form</a:t><a:t>fields</a:t>' }]);
  assert.equal(bundle.officeText(pptx, 'pptx'), 'Slide 1: Card form fields\nSlide 2: Receipt');
  const xlsx = makeZip([{ name: 'xl/workbook.xml', data: '<sheets><sheet name="Cards" sheetId="1"/></sheets>' }, { name: 'xl/sharedStrings.xml', data: '<sst><si><t>Visa</t></si><si><t>Expired card</t></si></sst>' }]);
  assert.equal(bundle.officeText(xlsx, 'xlsx'), 'Sheets: Cards\nVisa\nExpired card');
});

test('every attachment is listed with what happened to it, and unrelated files cost nothing but a line', async () => {
  const files = [
    { name: 'checkout-spec.md', mime: 'text/markdown', data: Buffer.from('# Checkout payment form\n\nThe shopper pays with a card.\nThe shopper pays with a card.\n\n\n\nThen a receipt is shown.') },
    { name: 'office-party.txt', mime: 'text/plain', data: Buffer.from('Cake on Friday') },
    { name: 'brand.psd', mime: 'image/vnd.adobe.photoshop', data: Buffer.from('x') },
    { name: 'contract.postman_collection.json', mime: 'application/json', data: Buffer.from('{}') }
  ];
  const result = await run(files, { options: { exclude: name => /postman/.test(name) } });
  assert.deepEqual(result.records.map(record => [record.name, record.status]), [['checkout-spec.md', 'excerpt'], ['office-party.txt', 'excerpt'], ['brand.psd', 'metadata_only'], ['contract.postman_collection.json', 'handled_elsewhere']]);
  assert.equal(result.records[0].excerpt, '# Checkout payment form\n\nThe shopper pays with a card.\n\nThen a receipt is shown.');
  assert.match(result.records[2].reason, /cannot be read/);
  assert.match(result.limitations[0], /1 attached file was not inspected/);
  assert.match(result.guidance, /ignore the rest without mention/);
});

test('files inside a zip are opened, listed under their container, and nested archives are not unpacked', async () => {
  const inner = makeZip([{ name: 'deep.txt', data: 'nested' }]);
  const zip = makeZip([{ name: 'notes/payment-flow.txt', data: 'Enter card, confirm, receipt shown.' }, { name: 'more.zip', data: inner, store: true }, { name: 'huge.bin', data: 'x', declared: 500_000_000 }]);
  const result = await run([{ name: 'story-pack.zip', mime: 'application/zip', data: zip }]);
  const byName = Object.fromEntries(result.records.map(record => [record.name, record]));
  assert.equal(byName['story-pack.zip'].status, 'archive');
  assert.equal(byName['notes/payment-flow.txt'].container, 'story-pack.zip');
  assert.match(byName['notes/payment-flow.txt'].excerpt, /Enter card/);
  assert.equal(byName['more.zip'].status, 'metadata_only');
  assert.match(byName['more.zip'].reason, /Nested archives/);
  assert.match(byName['huge.bin'].reason, /larger than the archive read limit/);
});

test('images fit the slots, the model is not given more than it can read, and an image that cannot be reduced is reported', async () => {
  const files = [1, 2, 3, 4, 5].map(index => ({ name: `screen-${index}.png`, mime: 'image/png', data: png(100 + index) }));
  const result = await run(files);
  assert.equal(result.images.length, 4);
  assert.equal(result.records.filter(record => record.status === 'attached').length, 4);
  assert.match(result.records.find(record => record.status === 'metadata_only').reason, /Only 4 images fit one request/);
  const oversized = await run([{ name: 'huge.png', mime: 'image/png', data: Buffer.concat([png(4000), Buffer.alloc(900_000)]) }]);
  assert.equal(oversized.images.length, 0);
  assert.match(oversized.records[0].reason, /too large or in a format that could not be reduced/);
});

test('a model without image support never receives pictures, and the files say so', async () => {
  const result = await run([{ name: 'screen.png', mime: 'image/png', data: png(120) }, { name: 'flow.mp4', mime: 'video/mp4', data: Buffer.alloc(100) }, { name: 'spec.md', data: Buffer.from('Checkout payment text') }], { options: { vision: false } });
  assert.equal(result.images.length, 0);
  assert.deepEqual(result.records.map(record => record.status), ['metadata_only', 'metadata_only', 'excerpt']);
  assert.match(result.records[0].reason, /cannot read images/);
});

test('the image-support lookup only runs when the Story has an image or recording', async () => {
  let lookups = 0;
  await run([{ name: 'spec.md', data: Buffer.from('Checkout payment text') }], { options: { vision: async () => { lookups++; return true; } } });
  assert.equal(lookups, 0);
  await run([{ name: 'a.png', data: png(100) }, { name: 'b.png', data: png(101) }], { options: { vision: async () => { lookups++; return true; } } });
  assert.equal(lookups, 1);
});

test('recordings are sampled into ordered frames that share the image slots', async () => {
  const frames = async (bytes, ext, count) => ({ duration: 30, frames: Array.from({ length: count }, (_, index) => ({ second: 5 + index * 10, bytes: Buffer.concat([Buffer.from([255, 216]), Buffer.from(`frame-${index}`), Buffer.alloc(200)]) })) });
  const result = await run([{ name: 'a.png', data: png(100) }, { name: 'walkthrough.mp4', mime: 'video/mp4', data: Buffer.alloc(1000) }], { deps: { tools: { scale: async () => null, frames } } });
  const video = result.records.find(record => record.name === 'walkthrough.mp4');
  assert.equal(video.status, 'attached');
  assert.deepEqual(video.frames.map(frame => frame.at), ['00:05', '00:15', '00:25']);
  assert.equal(video.duration_seconds, 30);
  assert.match(video.limitation, /3 still frames sampled in time order/);
  assert.equal(result.images.length, 4);
  assert.match(result.images[1].name, /walkthrough\.mp4 @00:05/);
});

test('a recording that cannot be sampled is listed, not hidden', async () => {
  const result = await run([{ name: 'walkthrough.mp4', mime: 'video/mp4', data: Buffer.alloc(1000) }]);
  assert.equal(result.records[0].status, 'metadata_only');
  assert.match(result.records[0].reason, /media converter that is not available/);
  const huge = await run([{ name: 'long.mp4', mime: 'video/mp4', data: Buffer.alloc(10) }], { deps: { db: { prepare: () => ({ all: async () => [{ id: 'file-0', story_id: 'story', file_name: 'long.mp4', mime_type: 'video/mp4', size_bytes: 500 * 1024 * 1024 }] }) } } });
  assert.match(huge.records[0].reason, /larger than the 120 MB inspection limit/);
});

test('PDF text comes from the configured extractor and is reported as unread when none exists', async () => {
  const unread = await run([{ name: 'brief.pdf', mime: 'application/pdf', data: Buffer.from('%PDF') }]);
  assert.match(unread.records[0].reason, /PDF text extraction is not configured/);
  const read = await run([{ name: 'brief.pdf', mime: 'application/pdf', data: Buffer.from('%PDF') }], { deps: { extractDocument: async (bytes, mime) => { assert.equal(mime, 'application/pdf'); return 'Checkout payment requirements'; } } });
  assert.equal(read.records[0].excerpt, 'Checkout payment requirements');
});

test('files of another Story or project, and users without both permissions, yield nothing', async () => {
  const files = [{ name: 'spec.md', data: Buffer.from('FOREIGN_PRIVATE_CONTENT') }];
  const foreign = await run(files, { deps: { attachments: downloads(files, { project_id: 'foreign' }) } });
  assert.equal(foreign.records[0].status, 'unavailable');
  assert.doesNotMatch(JSON.stringify(foreign), /FOREIGN_PRIVATE_CONTENT/);
  let queried = false;
  const denied = await run(files, { deps: { access: { getOptionalEvidenceAccess: async () => ({ 'requirement.view': true, 'attachment.view': false }) }, db: { prepare: () => { queried = true; return { all: async () => [] }; } } } });
  assert.deepEqual(denied.records, []);
  assert.equal(queried, false);
});

test('cancellation stops the read instead of returning partial evidence', async () => {
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(run([{ name: 'spec.md', data: Buffer.from('x') }], { options: { signal: controller.signal } }), { name: 'AbortError' });
});

test('readStoryAttachments hands images to the caller and keeps the per-file record shape', async t => {
  const access = require('@hellotest/platform/backend/services/optionalEvidenceAccess.service');
  const attachments = require('@hellotest/platform/backend/services/attachment.service');
  const db = require('@hellotest/platform/backend/src/db');
  const files = [{ name: 'screen.png', mime: 'image/png', data: png(120) }, { name: 'notes.txt', mime: 'text/plain', data: Buffer.from('Checkout payment notes') }];
  t.mock.method(access, 'getOptionalEvidenceAccess', permit.getOptionalEvidenceAccess);
  t.mock.method(db, 'prepare', rows(files).prepare);
  t.mock.method(attachments, 'download', downloads(files).download);
  let delivered;
  const records = await reader.readStoryAttachments({ storyId: 'story', projectId: 'project', user: { id: 'u' }, story, onImages: images => { delivered = images; } });
  assert.deepEqual(records.map(record => [record.name, record.status]), [['screen.png', 'attached'], ['notes.txt', 'excerpt']]);
  assert.equal(records[1].excerpt, 'Checkout payment notes');
  assert.equal(delivered.length, 1);
  assert.match(delivered[0].url, /^data:image\/png;base64,/);
  assert.equal(records[0].image_index, 0);
});

const ffmpeg = spawnSync('ffmpeg', ['-version']).status === 0;
test('real media: an oversized screenshot is re-encoded to fit and a recording yields time-ordered frames', { skip: !ffmpeg && 'ffmpeg is not installed' }, async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'story-evidence-test-'));
  try {
    const big = path.join(directory, 'big.png'), clip = path.join(directory, 'clip.mp4');
    assert.equal(spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=gray:size=1600x1000,noise=alls=40:allf=t', '-frames:v', '1', big]).status, 0);
    assert.equal(spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=10', '-t', '6', '-pix_fmt', 'yuv420p', clip]).status, 0);
    const bigBytes = fs.readFileSync(big), clipBytes = fs.readFileSync(clip);
    assert.ok(bigBytes.length > 560_000, 'the screenshot must be larger than a single image allowance');
    const result = await run([{ name: 'checkout-mockup.png', mime: 'image/png', data: bigBytes }, { name: 'checkout-walkthrough.mp4', mime: 'video/mp4', data: clipBytes }],
      { deps: { tools: bundle.mediaTools() } });
    const mockup = result.records.find(record => record.name === 'checkout-mockup.png');
    assert.equal(mockup.status, 'attached');
    assert.match(mockup.limitation, /Re-encoded smaller/);
    const walkthrough = result.records.find(record => record.name === 'checkout-walkthrough.mp4');
    assert.equal(walkthrough.status, 'attached');
    assert.ok(walkthrough.frames.length >= 2);
    assert.deepEqual(walkthrough.frames.map(frame => frame.at), [...walkthrough.frames.map(frame => frame.at)].sort());
    assert.ok(result.images.length >= 3 && result.images.length <= 4);
    assert.ok(result.images.reduce((total, image) => total + image.url.length, 0) <= 880_000);
    assert.ok(result.images.every(image => /^data:image\/(?:jpeg|png);base64,/.test(image.url)));
    const { normalizeReferenceImages } = require('@hellotest/platform/backend/src/utils/aiReferenceImages');
    assert.equal(normalizeReferenceImages(result.images, { max_images: 4 }).length, result.images.length, 'the model request accepts every image produced');
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});

test.after(() => require('@hellotest/platform/backend/src/db').close());
