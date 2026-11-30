import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, mkdirSync, cpSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

const root = new URL('../../', import.meta.url);
const { parse } = createRequire(new URL('services/platform/backend/package.json', root))('yaml');

test('local TestEngine roles share one source image without adding runtime dependencies between roles', () => {
  const { services } = parse(readFileSync(new URL('local-run/docker-compose.yml', root), 'utf8'));
  const source = services['testengine-api-worker'];
  assert.equal(source.build.dockerfile, 'Dockerfile');
  for (const role of ['web', 'quality', 'android']) {
    const worker = services[`testengine-${role}-worker`];
    assert.equal(worker.build.dockerfile_inline.trim(), 'FROM testengine_runtime');
    assert.equal(worker.build.additional_contexts.testengine_runtime, 'service:testengine-api-worker');
    assert.equal(worker.depends_on?.['testengine-api-worker'], undefined);
    assert.notEqual(worker.environment.TESTENGINE_WORKER_CLASS, source.environment.TESTENGINE_WORKER_CLASS);
  }
});

test('source startup gates the API on a migration job using the same image and databases', () => {
  const { services } = parse(readFileSync(new URL('local-run/docker-compose.yml', root), 'utf8'), { merge: true });
  const api = services.api;
  const migration = services['schema-migrate'];
  assert.equal(migration.image, api.image);
  assert.equal(migration.build, undefined);
  assert.equal(migration.restart, 'no');
  assert.equal(migration.depends_on.postgres.condition, 'service_healthy');
  assert.equal(api.depends_on['schema-migrate'].condition, 'service_completed_successfully');
  assert.equal(api.environment.HELLOTEST_SCHEMA_MODE, 'verify');
  assert.deepEqual(
    [migration.environment.DATABASE_URL, migration.environment.OBS_DATABASE_URL],
    [api.environment.DATABASE_URL, api.environment.OBS_DATABASE_URL],
  );
  assert.equal(api.depends_on.tika.condition, 'service_started');
});

test('local wrappers preserve Compose selection, argument boundaries and environment files', () => {
  const directory = mkdtempSync(join(tmpdir(), 'hellotest-local-compose-'));
  try {
    for (const name of ['local-run/bin', 'local-run/lib', 'scripts/lib', 'fake-bin']) mkdirSync(join(directory, name), { recursive: true });
    for (const name of ['local-run/bin/status.sh', 'local-run/bin/logs.sh', 'local-run/lib/compose.sh', 'scripts/lib/docker.sh']) cpSync(new URL(name, root), join(directory, name));
    writeFileSync(join(directory, 'local-run/.env.example'), 'EXAMPLE=initial\n');
    writeFileSync(join(directory, 'fake-bin/docker'), '#!/bin/sh\nif [ "$2" = version ]; then exit 0; fi\nprintf "%s\\n" "$PWD" "$@" > "$CAPTURE"\nexit "${FAKE_EXIT:-0}"\n', { mode: 0o755 });
    const env = { ...process.env, PATH: `${join(directory, 'fake-bin')}:${process.env.PATH}`, CAPTURE: join(directory, 'captured'), HELLOTEST_LOCAL_COMPOSE_FILE: 'custom stack.yml' };
    const run = (name, args = [], extra = {}) => spawnSync('sh', [join(directory, `local-run/bin/${name}.sh`), ...args], { env: { ...env, ...extra }, encoding: 'utf8' });
    assert.equal(run('status').status, 0);
    assert.ok(existsSync(join(directory, 'local-run/.env')));
    assert.deepEqual(readFileSync(env.CAPTURE, 'utf8').trim().split('\n'), [join(directory, 'local-run'), 'compose', '--env-file', '.env', '-f', 'custom stack.yml', 'ps']);
    writeFileSync(join(directory, 'local-run/.env'), 'EXAMPLE=retained\n');
    assert.equal(run('logs', ['api', '--tail', '17']).status, 0);
    assert.deepEqual(readFileSync(env.CAPTURE, 'utf8').trim().split('\n').slice(-5), ['logs', '-f', 'api', '--tail', '17']);
    assert.equal(readFileSync(join(directory, 'local-run/.env'), 'utf8'), 'EXAMPLE=retained\n');
    assert.equal(run('status', [], { FAKE_EXIT: '9' }).status, 9);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
