const test = require('node:test');
const assert = require('node:assert/strict');
const { createRequire } = require('node:module');
const { resolve } = require('node:path');
const fastify = require('fastify');
const platformRequire = createRequire(resolve(__dirname, '../../../platform/backend/package.json'));

test('ZIP uploads share the advertised limit, including files above one MiB', async t => {
  const previousLimit = process.env.REPOSITORY_UPLOAD_MAX_BYTES;
  const limit = 2 * 1024 * 1024;
  process.env.REPOSITORY_UPLOAD_MAX_BYTES = String(limit);
  t.after(() => {
    if (previousLimit === undefined) delete process.env.REPOSITORY_UPLOAD_MAX_BYTES;
    else process.env.REPOSITORY_UPLOAD_MAX_BYTES = previousLimit;
  });
  const app = fastify();
  t.after(() => app.close());
  await app.register(platformRequire('@fastify/multipart'));
  app.decorate('authenticate', async req => { req.user = { id: 'actor' }; });
  app.decorate('requirePermission', () => async () => {});
  const service = require('../../backend/agents/repositoryAgents.service');
  t.mock.method(service, 'requireScope', async () => {});
  const createRun = t.mock.method(service, 'createRun', async (_input, _actor, { file }) => ({ id: 'run', size: file.size }));
  const compiler = require('../../backend/agents/compiler');
  t.mock.method(compiler, 'runtimeStatus', async () => ({ available: true }));
  await app.register(require('../../backend/routes/repositoryAgents.routes'));

  const catalog = await app.inject({ url: '/repository-agents' });
  assert.equal(catalog.json().limits.max_upload_bytes, limit);
  assert.ok(catalog.json().limits.max_archive_bytes > limit, 'Git analysis keeps the storage quota');

  const upload = async size => {
    const bytes = Buffer.alloc(size);
    bytes.writeUInt32LE(0x04034b50);
    const data = new FormData();
    data.set('project_id', 'project');
    data.set('agent_type', 'object_repository');
    data.set('file', new Blob([bytes], { type: 'application/zip' }), 'source.zip');
    const body = new Response(data);
    return app.inject({ method: 'POST', url: '/repository-agents/runs',
      headers: { 'content-type': body.headers.get('content-type') }, payload: Buffer.from(await body.arrayBuffer()) });
  };
  const accepted = await upload(limit);
  assert.equal(accepted.statusCode, 202);
  assert.equal(accepted.json().size, limit);
  const rejected = await upload(limit + 1);
  assert.equal(rejected.statusCode, 413);
  assert.equal(createRun.mock.callCount(), 1, 'rejected files never create a run');
});
