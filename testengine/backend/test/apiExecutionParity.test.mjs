import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const artifactRoot = await mkdtemp(path.join(tmpdir(), 'testengine-api-parity-'));
process.env.ARTIFACT_ROOT = artifactRoot;
const { executeApiStepInEngine } = await import('../dist/lib/apiEngine.js');
const { queueRunExecution, saveAcceptedRun } = await import('../dist/lib/executor.js');
const { buildAcceptedRun } = await import('../dist/lib/pipeline.js');
const { readJsonPathValue } = await import('../dist/lib/apiJsonPath.js');
test.after(() => rm(artifactRoot, { recursive: true, force: true }));

test('JSONPath captures preserve richer prototype selections without evaluating scripts', () => {
  const data = { items: [{ token: 'first' }, { token: 'second' }], 'a.b': { 'spaced key': 0 }, nil: null, empty: [] };
  for (const [query, expected] of [
    ['$.items[*].token', 'first'], ['$..token', 'first'], ['$.items[1:2].token', 'second'],
    ["$['a.b']['spaced key']", 0], ['$.nil', null], ['$.empty', []], ['$.items', data.items]
  ]) assert.deepEqual(readJsonPathValue(data, query), { found: true, value: expected }, query);
  assert.deepEqual(readJsonPathValue(false, '$'), { found: true, value: false });
  assert.equal(readJsonPathValue(data, '$.missing').found, false);
  assert.equal(readJsonPathValue(data, 'items[0]').found, false);
  assert.equal(readJsonPathValue(data, '$.constructor').found, false);
  assert.equal(readJsonPathValue(data, '$.items[?(@.token)]').found, false, 'script filters stay disabled');
});

test('queued and direct API runs share JSONPath assertions, captures, and authored timeouts', async (t) => {
  const responseBody = { users: [{ token: 'kept-token' }], 'release.name': 'R1', list: [1, 2], records: [{ id: 1, state: 'ready' }] };
  const timeouts = [];
  const visited = [];
  t.mock.method(AbortSignal, 'timeout', (milliseconds) => { timeouts.push(milliseconds); return new AbortController().signal; });
  let callback;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (String(url) === 'http://callback.test/result') {
      callback = JSON.parse(options.body);
      return new Response('{}');
    }
    assert.ok(options.signal instanceof AbortSignal);
    visited.push(String(url));
    return Response.json(responseBody);
  });
  const step = { id: 'step-1', order: 1, step_type: 'api', api_request: {
    url: 'http://app.test/data', timeout_ms: 45000,
    validations: [
      { kind: 'json_path', target: '$..token', expected: 'kept-token' },
      { kind: 'json_path', target: "$['release.name']", expected: 'R1' },
      { kind: 'json_path', target: '$.list', expected: '[1,2]' },
      { kind: 'json_path', target: '$.records[0]', expected: '{"state":"ready","id":1}' },
      { kind: 'json_path', target: '$.records', operator: 'contains', expected: '{"state":"ready","id":1}' }
    ],
    captures: [{ path: '$.users[*].token', parameter: 'token' }]
  } };
  const successor = {id:'step-2',order:2,step_type:'api',api_request:{url:'http://app.test/use/@r.token',timeout_ms:45000,
    validations:[{kind:'json_path',target:"$['release.name']",expected:'R1'}]}};
  const envelope = {
    engine_run_id: 'api-parity', hellotest_run_id: 'run-1', hellotest_test_case_id: 'case-1',
    hellotest_test_case_title: 'API parity', steps: [step,successor], artifact_policy: { video_mode: 'off' },
    callback: { url: 'http://callback.test/result', signing_secret: 'fixture-secret' }
  };
  const queued = await executeApiStepInEngine(envelope, step);
  assert.equal(queued.status, 'passed');
  assert.deepEqual(queued.captures, { token: 'kept-token' });
  const queuedSuccessor = await executeApiStepInEngine(envelope, successor, queued.captures);
  assert.equal(queuedSuccessor.status,'passed');
  const run = saveAcceptedRun(envelope, buildAcceptedRun(envelope));
  await queueRunExecution(envelope, run, { info() {}, error() {} });
  assert.equal(callback.case_result.status, 'passed');
  assert.deepEqual(callback.case_result.logs.stepCaptures['step-1'], {token:'[REDACTED]'});
  assert.equal(callback.case_result.logs.stepStatuses['step-2'],'passed','direct execution keeps raw captures for the successor');
  assert.equal(visited.filter(url=>url==='http://app.test/use/kept-token').length,2,'queued and direct successors both used the real capture');
  const secretPaths=[];
  const inspect=(value,path='')=>{if(typeof value==='string'&&value.includes('kept-token'))secretPaths.push(path);else if(value&&typeof value==='object')for(const[key,entry]of Object.entries(value))inspect(entry,path?`${path}.${key}`:key);};
  inspect(callback);
  assert.deepEqual(secretPaths,[],'only public diagnostic copies are masked');
  assert.deepEqual(queued.captures, { token: 'kept-token' }, 'public redaction cannot mutate raw queued captures');
  assert.deepEqual(timeouts, [45000, 45000, 45000, 45000]);
});

test('API timeout remains attached while the response body is being read', async (t) => {
  const controller = new AbortController();
  t.mock.method(AbortSignal, 'timeout', (milliseconds) => {
    assert.equal(milliseconds, 1000, 'timeout is bounded to at least one second');
    return controller.signal;
  });
  let bodyStarted;
  const readingBody = new Promise(resolve => { bodyStarted = resolve; });
  t.mock.method(globalThis, 'fetch', async (_url, { signal }) => ({
    text: () => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      bodyStarted();
    })
  }));
  const pending = executeApiStepInEngine({}, { api_request: { url: 'http://app.test/slow', timeout_ms: 1 } });
  const rejected = assert.rejects(pending, error => error.name === 'TimeoutError');
  await readingBody;
  controller.abort(new DOMException('API response deadline reached', 'TimeoutError'));
  await rejected;
});

test('direct runs report a failed case when an API deadline expires', async (t) => {
  const controller = new AbortController();
  t.mock.method(AbortSignal, 'timeout', milliseconds => {
    assert.equal(milliseconds, 30000, 'unconfigured requests have a bounded default');
    return controller.signal;
  });
  let requestStarted;
  const started = new Promise(resolve => { requestStarted = resolve; });
  let callback;
  t.mock.method(globalThis, 'fetch', async (url, { signal, body }) => {
    if (url === 'http://callback.test/result') {
      callback = JSON.parse(body);
      return new Response('{}');
    }
    return new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      requestStarted();
    });
  });
  const envelope = {
    engine_run_id: 'api-deadline', hellotest_run_id: 'run-2', hellotest_test_case_id: 'case-2',
    steps: [{ id: 'slow', order: 1, step_type: 'api', api_request: { url: 'http://app.test/slow' } }],
    artifact_policy: { video_mode: 'off' }, callback: { url: 'http://callback.test/result', signing_secret: 'fixture-secret' }
  };
  const pending = queueRunExecution(envelope, saveAcceptedRun(envelope, buildAcceptedRun(envelope)), { info() {}, error() {} });
  await started;
  controller.abort(new DOMException('API request timed out', 'TimeoutError'));
  await pending;
  assert.equal(callback.case_result.status, 'failed');
  assert.match(callback.case_result.error, /timed out/);
});

test('unsupported direct-run steps fail without invoking a runner', async (t) => {
  let callback;
  t.mock.method(globalThis, 'fetch', async (url, { body }) => {
    assert.equal(url, 'http://callback.test/result', 'unsupported steps must not make a target request');
    callback = JSON.parse(body);
    return new Response('{}');
  });
  const envelope = {
    engine_run_id: 'unsupported-run', hellotest_run_id: 'run-3', hellotest_test_case_id: 'case-3',
    steps: [{ id: 'bad', order: 1, step_type: 'unified', api_request: { url: 'http://app.test/never' } }],
    artifact_policy: { video_mode: 'off' }, callback: { url: 'http://callback.test/result', signing_secret: 'fixture-secret' }
  };
  await queueRunExecution(envelope, saveAcceptedRun(envelope, buildAcceptedRun(envelope)), { info() {}, error() {} });
  assert.equal(callback.case_result.status, 'failed');
  assert.match(callback.case_result.error, /unsupported step type/);
});

for (const optional of [false,true]) test(`direct cancellation during the last ${optional?'optional':'required'} action cannot pass or run cleanup`, async t=>{
  const controller=new AbortController(),visited=[];let callback;
  t.mock.method(globalThis,'fetch',async(url,{body})=>{
    if(url==='http://callback.test/result'){callback=JSON.parse(body);return Response.json({});}
    visited.push(new URL(url).pathname);
    if(String(url).endsWith('/last'))controller.abort(new Error('Run cancelled during last action'));
    return Response.json({},{status:optional&&String(url).endsWith('/last')?500:200});
  });
  const step=(id,order)=>({id,order,step_type:'api',api_request:{url:'http://app.test/'+id},
    ...(optional&&id==='last'?{automation_code:'// @hellotest-options optional\n'}:{})});
  const envelope={engine_run_id:'direct-last-cancel-'+optional,hellotest_run_id:'run-cancel',hellotest_test_case_id:'case-cancel',
    steps:[step('first',1),step('last',2)],artifact_policy:{video_mode:'off'},
    hooks:[{id:'cleanup',name:'Cleanup',scope:'test',phase:'post',steps:[step('cleanup',1)]}],
    callback:{url:'http://callback.test/result',signing_secret:'fixture-secret'}};
  await queueRunExecution(envelope,saveAcceptedRun(envelope,buildAcceptedRun(envelope)),{info(){},error(){}},{signal:controller.signal});
  assert.deepEqual(visited,['/first','/last']);
  assert.equal(callback.case_result.status,'failed');
  assert.match(callback.case_result.error,/Run cancelled during last action/);
  assert.equal(callback.case_result.logs.stepStatuses.last,'failed');
});

for (const failure of ['case', 'setup', 'blocked-setup', 'continue-setup']) test(`direct execution runs teardown once after ${failure} failure`, async (t) => {
  const visited = [];
  let callback;
  t.mock.method(globalThis, 'fetch', async (url, { body }) => {
    if (url === 'http://callback.test/result') {
      callback = JSON.parse(body);
      return Response.json({});
    }
    const action = new URL(url).pathname.slice(1);
    visited.push(action);
    if (failure === 'continue-setup' && action === 'setup') throw new Error('Setup network error');
    return Response.json({}, { status: action === (failure === 'case' ? 'case' : 'setup') ? 500 : 200 });
  });
  const step = (id) => ({ id, order: 1, action: id, step_type: 'api', api_request: { url: `http://app.test/${id}` } });
  const envelope = {
    engine_run_id: `direct-hooks-${failure}`, hellotest_run_id: 'run-hooks', hellotest_test_case_id: 'case-hooks',
    steps: [step('case')], artifact_policy: { video_mode: 'off' },
    hooks: [
      { id: 'setup-hook', name: 'Setup', scope: 'case', phase: 'pre', fail_behavior: failure === 'blocked-setup' ? 'mark-blocked' : failure === 'continue-setup' ? 'continue' : 'fail-run', steps: [step('setup')] },
      { id: 'cleanup-hook', name: 'Cleanup', scope: 'case', phase: 'post', fail_behavior: 'fail-run', steps: [step('cleanup')] }
    ],
    callback: { url: 'http://callback.test/result', signing_secret: 'fixture-secret' }
  };
  await queueRunExecution(envelope, saveAcceptedRun(envelope, buildAcceptedRun(envelope)), { info() {}, error() {} });
  assert.deepEqual(visited, ['case','continue-setup'].includes(failure) ? ['setup', 'case', 'cleanup'] : ['setup', 'cleanup']);
  assert.equal(callback.case_result.status, failure === 'blocked-setup' ? 'blocked' : failure === 'continue-setup' ? 'passed' : 'failed');
  assert.equal(callback.case_result.logs.stepStatuses['case:post:cleanup-hook:cleanup'], 'passed');
});
