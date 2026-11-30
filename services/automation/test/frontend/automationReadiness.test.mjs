import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';
import { parseApiRequestSource } from '../../frontend/lib/apiRequestSource.ts';
import { isAutomationStepMapped } from '../../frontend/lib/automationStepPersistence.ts';
import * as automationRuntime from '../../frontend/lib/automationRuntime.ts';
import { assertAutomationDispatchAccepted, AutomationStartError, retrySavedAutomationRun, startRemoteAutomationRun, verifyCreatedAutomationRun } from '../../frontend/lib/automationRunDispatch.ts';

const lib = {};
const code = ts.transpileModule(fs.readFileSync(new URL('../../frontend/lib/automationReadiness.ts', import.meta.url), 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
new Function('require', 'exports', code)(name => name.includes('apiRequestSource') ? { parseApiRequestSource } : name.includes('automationRuntime') ? automationRuntime : { isAutomationStepMapped }, lib);
const item = { id: 'one', app_type_id: 'app', title: 'Checkout', automated: 'yes', status: 'active', revision: 3, automation_status: 'ready' };
const step = { id: 's1', test_case_id: 'one', step_order: 1, step_type: 'web', action: 'Open checkout', expected_result: 'Checkout is visible', automation_code: 'await page.goto("https://app.test");' };

test('run readiness uses saved executable plans, treats skips explicitly, and preserves source-hidden run roles', () => {
  assert.equal(lib.assessAutomationReadiness(item, [step]).ready, true);
  const blank = lib.assessAutomationReadiness(item, [{ ...step, automation_code: '// pending' }]);
  assert.equal(blank.ready, false); assert.match(blank.issues[0].message, /executable/);
  assert.equal(lib.assessAutomationReadiness(item, [{ ...step, automation_code: '' }], 'build').ready, true);
  assert.equal(lib.assessAutomationReadiness(item, [step], 'run', ['s1']).ready, false);
  assert.equal(lib.assessAutomationReadiness(item, [{ ...step, automation_code: '// @hellotest-options skip' }]).ready, false);
  const quoted = lib.assessAutomationReadiness(item, [{ ...step, automation_code: 'const sample = "// @hellotest-options skip example";\nawait web.click("#save");' }]);
  assert.equal(quoted.ready, true); assert.equal(quoted.skippedCount, 0); assert.equal(quoted.runnableCount, 1);
  assert.equal(lib.assessAutomationReadiness(item, [{ ...step, automation_code: '' }], 'run', [], false).ready, true);
  assert.equal(lib.assessAutomationReadiness({ ...item, automation_status: 'incomplete' }, [step], 'run', [], false).ready, false);
  assert.equal(lib.assessAutomationReadiness(item, []).ready, false);
  assert.equal(lib.assessAutomationReadiness({ ...item, automated: 'no' }, [step]).ready, false);
});

test('request readiness rejects malformed API requests and detects source changes without a case revision bump', () => {
  const api = { ...step, step_type: 'api', automation_code: '', api_request: { url: '/orders', method: 'FETCH' } };
  assert.equal(lib.assessAutomationReadiness(item, [api]).ready, false);
  assert.notEqual(lib.assessAutomationReadiness(item, [step]).planSignature, lib.assessAutomationReadiness(item, [{ ...step, automation_code: 'await page.reload();' }]).planSignature);
  assert.throws(() => lib.requireReadyAutomation([lib.assessAutomationReadiness(item, [api])]), /Checkout/);
});

test('partial API requests are editable but do not appear ready', () => {
  const api = { ...step, step_type: 'api', automation_code: '// @hellotest-options optional',
    api_request: { url: '/orders', method: 'GET', auth: { type: 'bearer', credential_reference: '' } } };
  assert.equal(isAutomationStepMapped(api), false);
  assert.match(lib.assessAutomationReadiness(item, [api]).issues[0].message, /credential reference/);
  const withCapture = { ...api, api_request: { ...api.api_request, auth: { type: 'bearer', credential_reference: '@r.token' },
    captures: [{ path: '', parameter: '@r.orderId' }] } };
  assert.equal(isAutomationStepMapped(withCapture), false);
  assert.match(lib.assessAutomationReadiness(item, [withCapture]).issues[0].message, /path and parameter/);
});

test('build preflight detects API requests in unimplemented Web defaults without changing run preflight',()=>{
 const api={...step,automation_code:'',action:'Send a POST request to /orders'};
 const build=lib.assessAutomationReadiness(item,[api],'build');
 assert.equal(build.ready,true);assert.deepEqual(build.runtimes,['api']);
 const run=lib.assessAutomationReadiness(item,[api],'run');
 assert.equal(run.ready,false);assert.deepEqual(run.runtimes,['web']);
});

test('prompt-only AI planning is allowed without inventing a saved step and execution remains blocked', async () => {
  const described = { ...item, description: '<p>Register a new user and verify the account page.</p>' };
  const prompt = 'Open checkout and verify the basket total.';
  assert.equal(lib.assessAutomationReadiness(item, [], 'build').ready, false);
  assert.equal(lib.assessAutomationReadiness(described, [], 'build').ready, true);
  assert.equal(lib.assessAutomationReadiness(item, [], 'build', [], true, prompt).ready, true);
  assert.equal(lib.assessAutomationReadiness(described, [], 'run').ready, false);
  assert.equal(lib.assessAutomationReadiness({ ...item, description: '<p> </p>' }, [], 'build').ready, false);
  const results = await lib.inspectAutomationTargets(['one'], 'app', { getCase: async () => item, getSteps: async () => [] }, 'build', [], undefined, true, prompt);
  assert.equal(results[0].ready, true);
  assert.equal(results[0].stepCount, 0);
  assert.equal(results[0].issues[0].severity, 'warning');
});

test('build reads and reuses scoped manual steps for empty plans without opening execution readiness', async () => {
  const calls = [];
  const manual = { ...item, id: 'manual', automated: 'no' };
  const reader = {
    getCase: async id => {
      calls.push(id);
      return id === 'manual' ? manual : { ...item, id, manual_test_case_ids: ['manual'] };
    },
    getSteps: async id => id === 'manual' ? [{ ...step, test_case_id: id, automation_code: '' }] : [],
  };
  const results = await lib.inspectAutomationTargets(['one', 'two'], 'app', reader, 'build');
  assert.deepEqual(results.map(result => [result.ready, result.stepCount, result.manualStepCount]), [[true, 0, 1], [true, 0, 1]]);
  assert.match(results[0].issues[0].message, /linked manual steps and their expected results/);
  assert.equal(calls.filter(id => id === 'manual').length, 1);
  const [execution] = await lib.inspectAutomationTargets(['one'], 'app', reader, 'run');
  assert.equal(execution.ready, false);
  assert.equal(calls.filter(id => id === 'manual').length, 1);

  const wrongApplication = { ...reader, getCase: async id => id === 'manual' ? { ...manual, app_type_id: 'other' } : reader.getCase(id) };
  const blocked = await lib.inspectAutomationTargets(['one'], 'app', wrongApplication, 'build', [], undefined, true, 'Complete signup');
  assert.throws(() => lib.requireReadyAutomation(blocked), /Load every linked manual case/);
  await assert.rejects(lib.readLinkedManualSteps('manual', 'app', {
    ...reader, getSteps: async id => [...await reader.getSteps(id), { ...step, id: 'empty', test_case_id: id, action: '<p>&nbsp;</p>' }],
  }), /saved actions for every step/);
});

test('API case readiness keeps its runtime in a Web application, including an empty authored plan', () => {
  const apiCase = { ...item, automation_case_type: 'api', description: 'Create an order through the REST API.' };
  assert.deepEqual(lib.assessAutomationReadiness(apiCase, [], 'build').runtimes, ['api']);
  const legacyDefault = { ...step, action: 'Verify order status', automation_code: '' };
  assert.deepEqual(lib.assessAutomationReadiness(apiCase, [legacyDefault], 'build').runtimes, ['api']);
  const request = { ...step, step_type: 'api', automation_code: '', api_request: { method: 'GET', url: 'https://fixture.example.test/health' } };
  const run = lib.assessAutomationReadiness(apiCase, [request]);
  assert.equal(run.ready, true);
  assert.deepEqual(run.runtimes, ['api']);
});

test('preflight checks exact deduplicated targets and enforces application and step scope with bounded requests', async () => {
  const calls = []; let active = 0; let peak = 0;
  const reader = {
    getCase: async id => { calls.push(id); active++; peak = Math.max(peak, active); await new Promise(resolve => setTimeout(resolve, 5)); active--; return { ...item, id }; },
    getSteps: async id => [{ ...step, test_case_id: id }]
  };
  const results = await lib.inspectAutomationTargets(['one', 'one', 'two', 'three', 'four', 'five'], 'app', reader);
  assert.deepEqual(results.map(result => result.id), ['one', 'two', 'three', 'four', 'five']);
  assert.equal(calls.length, 5); assert.ok(peak <= 4);
  await assert.rejects(lib.inspectAutomationTargets([], 'app', reader), /Select/);
  await assert.rejects(lib.inspectAutomationTargets(['one'], 'other', reader), /outside/);
  await assert.rejects(lib.inspectAutomationTargets(['one'], 'app', { ...reader, getSteps: async () => [{ ...step, test_case_id: 'another' }] }), /outside/);
  const controller = new AbortController(); controller.abort();
  await assert.rejects(lib.inspectAutomationTargets(['one'], 'app', reader, 'run', [], controller.signal), /cancelled/);
});

test('remote start failures preserve the durable execution and retries start the same ID', async () => {
  const receipt = { id: 'saved-run', caseIds: ['one'], projectId: 'p', appTypeId: 'app', mode: 'remote' };
  let captured;
  await assert.rejects(startRemoteAutomationRun(receipt, async id => { assert.equal(id, 'saved-run'); throw new Error('Engine offline'); }), error => {
    captured = error; assert.ok(error instanceof AutomationStartError); assert.equal(error.receipt, receipt); return true;
  });
  const calls = [];
  const result = await startRemoteAutomationRun(captured.receipt, async id => { calls.push(id); return { started: true, queued_for_engine_count: 1 }; });
  assert.deepEqual(calls, ['saved-run']); assert.equal(result, receipt);
});

test('recovery reads durable state and cannot start an execution twice after a lost successful response', async () => {
  const receipt = { id: 'saved-run', caseIds: ['one'], projectId: 'p', appTypeId: 'app', mode: 'remote' };
  let starts = 0;
  const alreadyStarted = await retrySavedAutomationRun(receipt, async id => ({ id, project_id: 'p', app_type_id: 'app', status: 'running' }), async () => { starts++; });
  assert.equal(alreadyStarted.alreadyStarted, true); assert.equal(starts, 0);
  const started = await retrySavedAutomationRun(receipt, async id => ({ id, project_id: 'p', app_type_id: 'app', status: 'queued' }), async () => { starts++; return { started: true, queued_for_engine_count: 1 }; });
  assert.equal(started.alreadyStarted, false); assert.equal(starts, 1);
  await assert.rejects(retrySavedAutomationRun(receipt, async id => ({ id, project_id: 'other', app_type_id: 'app', status: 'running' }), async () => {}), /outside/);
  await assert.rejects(retrySavedAutomationRun(receipt, async id => ({ id, project_id: 'p', app_type_id: 'app', status: null }), async () => { starts++; }), /no current status/);
  assert.equal(starts, 1);
});

test('zero or partial automated handoff retains the run as evidence instead of inventing a successful start', async () => {
  const receipt = { id: 'saved-run', caseIds: ['one'], projectId: 'p', appTypeId: 'app', mode: 'remote' };
  assert.throws(() => assertAutomationDispatchAccepted({ started: true, queued_for_engine_count: 0, warnings: ['Engine offline'] }, receipt), error => error instanceof AutomationStartError && error.receipt.retryAllowed === false && /Engine offline/.test(error.message));
  await assert.rejects(startRemoteAutomationRun(receipt, async () => ({ started: true, queued_for_engine_count: 1, unsupported_automated_case_count: 1 })), error => error.receipt.retryAllowed === false);
  assert.doesNotThrow(() => assertAutomationDispatchAccepted({ started: true, queued_for_engine_count: 2, unsupported_automated_case_count: 0 }, receipt));
});

test('local acceptance uses the acknowledged local count while remote acceptance uses queued engine work', () => {
  const local = { id: 'saved-local', caseIds: ['one', 'one'], projectId: 'p', appTypeId: 'app', mode: 'local' };
  const response = { id: local.id, started: true, execution_mode: 'local', automated_case_count: 1,
    local_run_count: 1, queued_for_engine_count: 0, unsupported_automated_case_count: 0 };
  assert.doesNotThrow(() => assertAutomationDispatchAccepted(response, local));
  assert.doesNotThrow(() => assertAutomationDispatchAccepted({ ...response, local_run_count: 3 }, local), 'Dataset iterations can outnumber selected cases.');
  const remote = { ...local, mode: 'remote' };
  assert.doesNotThrow(() => assertAutomationDispatchAccepted({ ...response, execution_mode: 'remote', local_run_count: 0, queued_for_engine_count: 1 }, remote));
  assert.throws(() => assertAutomationDispatchAccepted(response, remote), AutomationStartError);
  assert.throws(() => assertAutomationDispatchAccepted({ ...response, local_run_count: 0, queued_for_engine_count: 1 }, local), AutomationStartError);
});

test('incomplete counts, malformed receipts and failed or uncertain acknowledgements never claim a complete handoff', () => {
  const receipt = { id: 'saved-local', caseIds: ['one', 'two'], projectId: 'p', appTypeId: 'app', mode: 'local' };
  const response = { id: receipt.id, started: true, execution_mode: 'local', automated_case_count: 2,
    local_run_count: 2, queued_for_engine_count: 0, unsupported_automated_case_count: 0 };
  const invalid = [undefined, null, 1, {}, { started: true },
    { ...response, started: false }, { ...response, acknowledgement: 'unknown' },
    { ...response, acknowledgement: 'failed' }, { ...response, accepted: false }, { ...response, status: 'failed' },
    { ...response, id: 'another-run' }, { ...response, local_run_count: 1 },
    { ...response, automated_case_count: 3 }, { ...response, automated_case_count: 1 },
    { ...response, unsupported_automated_case_count: 1 }, { ...response, queued_for_engine_count: 1 },
    ...[NaN, Infinity, -1, 1.5, '2'].map(local_run_count => ({ ...response, local_run_count }))];
  for (const summary of invalid) assert.throws(() => assertAutomationDispatchAccepted(summary, receipt),
    error => error instanceof AutomationStartError && error.receipt.id === receipt.id && error.receipt.retryAllowed === false);
  assert.throws(() => assertAutomationDispatchAccepted({ ...response, warnings: [null, 'Host declined the run'] , started: false }, receipt), /Host declined the run/);
});

test('a paired-agent replay acknowledges the same saved run without reconstructing counts or starting another execution', () => {
  const receipt = { id: 'saved-local', caseIds: ['one'], projectId: 'p', appTypeId: 'app', mode: 'local' };
  const replay = { id: receipt.id, started: true, execution_mode: 'local', idempotent_replay: true, local_dispatch: { execution_id: receipt.id } };
  assert.doesNotThrow(() => assertAutomationDispatchAccepted(replay, receipt));
  for (const summary of [{ ...replay, acknowledgement: 'unknown' }, { ...replay, local_dispatch: { execution_id: 'another' } }, { ...replay, local_run_count: 0 }]) {
    assert.throws(() => assertAutomationDispatchAccepted(summary, receipt), AutomationStartError);
  }
});

test('creation acknowledgement is verified by reading scope and state without a second start', async () => {
 const receipt = { id:'created',caseIds:['one'],projectId:'p',appTypeId:'app',mode:'remote' };
 const started = await verifyCreatedAutomationRun(receipt, async id => ({id,project_id:'p',app_type_id:'app',status:'running'}));assert.equal(started,receipt);
 await assert.rejects(verifyCreatedAutomationRun(receipt,async id=>({id,project_id:'p',app_type_id:'app',status:'queued'})),error=>error instanceof AutomationStartError&&error.receipt.id==='created');
 await assert.rejects(verifyCreatedAutomationRun(receipt,async()=>{throw new Error('Read receipt unavailable')}),error=>error.receipt===receipt);
 await assert.rejects(verifyCreatedAutomationRun(receipt,async id=>({id,project_id:'foreign',app_type_id:'app',status:'running'})),error=>error.receipt.retryAllowed===false);
});
