const test = require('node:test');
const assert = require('node:assert/strict');
const { verifySchema, schemaMode, REQUIRED_SCHEMA_VERSION } = require('../src/db/schemaReadiness');

test('schema verification uses only reads and requires a committed compatible receipt', async () => {
  for (const [present, version, valid] of [[false, null, false], [true, null, false], [true, 0, false], [true, "invalid", false], [true, 1, false], [true, 2, false], [true, 3, false], [true, 4, false], [true, 5, false], [true, 6, false], [true, 7, false], [true, 8, false], [true, 9, false], [true, 10, false], [true, 11, false], [true, REQUIRED_SCHEMA_VERSION - 1, false], [true, REQUIRED_SCHEMA_VERSION, true], [true, REQUIRED_SCHEMA_VERSION + 1, true]]) {
    const db = { prepare: sql => {
      assert.match(sql, /^SELECT /);
      return { get: async () => sql.includes('missing_columns') ? {missing_columns:0} : sql.includes('to_regclass') ? { name: present ? 'runtime_schema_receipts' : null } : version === null ? undefined : { version } };
    } };
    if (valid) await verifySchema(db, 'main');
    else await assert.rejects(verifySchema(db, 'main'), { code: 'SCHEMA_MIGRATION_REQUIRED', statusCode: 503 });
  }
});
test('schema mode defaults to compatible local startup and rejects mistyped deployment values', t => {
  const old = process.env.HELLOTEST_SCHEMA_MODE;
  t.after(() => { if (old === undefined) delete process.env.HELLOTEST_SCHEMA_MODE; else process.env.HELLOTEST_SCHEMA_MODE = old; });
  delete process.env.HELLOTEST_SCHEMA_MODE;
  assert.equal(schemaMode(), 'migrate');
  process.env.HELLOTEST_SCHEMA_MODE = 'verify';
  assert.equal(schemaMode(), 'verify');
  process.env.HELLOTEST_SCHEMA_MODE = 'verfy';
  assert.throws(schemaMode, /must be migrate or verify/);
});

test('a current receipt cannot hide missing authentication, frozen-scope or generation columns',async()=>{
 const db={prepare:sql=>({get:async()=>sql.includes('to_regclass')?{name:'runtime_schema_receipts'}:sql.includes('missing_columns')?{missing_columns:1}:{version:REQUIRED_SCHEMA_VERSION}})};
 await assert.rejects(verifySchema(db,'main'),{code:'SCHEMA_MIGRATION_REQUIRED',statusCode:503});
});

test('the deployment verifier reads both committed schema receipts and identifies the failing phase', async t => {
  const db = require('../src/db');
  const obsDb = require('../src/obsDb');
  const { verify } = require('../src/migrate');
  const checkedComponents = [];
  let obsVersion = 3;

  for (const [handle, component] of [[db, 'main'], [obsDb, 'observability']]) {
    t.mock.method(handle, 'query', () => assert.fail('Verification used an unprepared query'));
    t.mock.method(handle, 'transaction', () => assert.fail('Verification opened a migration transaction'));
    t.mock.method(handle, 'prepare', sql => {
      assert.match(sql, /^SELECT /);
      return { get: async (...args) => {
        if (sql.includes('to_regclass')) return { name: 'runtime_schema_receipts' };
        if (sql.includes('missing_columns')) return { missing_columns: 0 };
        assert.deepEqual(args, [component]);
        checkedComponents.push(component);
        return { version: component === 'main' ? REQUIRED_SCHEMA_VERSION : obsVersion };
      } };
    });
  }

  await verify();
  assert.deepEqual(checkedComponents, ['main', 'observability']);
  obsVersion = 2;
  await assert.rejects(verify(), { message: /Observability schema verification \(SCHEMA_MIGRATION_REQUIRED\)/ });
});
