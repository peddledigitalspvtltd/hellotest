import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Fastify from 'fastify';

const require = createRequire(import.meta.url);
const { inspectExecutablePlan, prepareExecutablePlan } = require('../../../../services/automation/backend/services/automationReadiness.service.js');
const { compilePlaywrightCodegen } = require('../../../../services/automation/backend/lib/recording/automationCodegenImport');

test('linked action sections preserve authored results and direct cancellation retains evidence', { timeout: 45_000 }, async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'hellotest-linked-sections-'));
  const previousEnvironment = Object.fromEntries(['ARTIFACT_ROOT', 'TESTENGINE_SHARED_SECRET', 'HELLOTEST_API_BASE_URL'].map(key => [key, process.env[key]]));
  const app = Fastify();
  const cancellation = new AbortController();
  const visits = new Map();
  const submissions = new Map();
  let callback;
  let completion;
  const reports = [];

  app.get('/blank', async (_request, reply) => reply.type('text/html').send('<!doctype html><title>New browser session</title>'));
  app.get('/cancel-navigation', async (_request, reply) => {
    cancellation.abort(new Error('Browser execution cancelled by the fixture.'));
    return reply.type('text/html').send('<!doctype html><title>Cancelled navigation</title>');
  });
  app.get('/form/:scenario', async (request, reply) => {
    const { scenario } = request.params;
    visits.set(scenario, (visits.get(scenario) || 0) + 1);
    return reply.type('text/html').send(`<!doctype html><title>Linked sections fixture</title>
      <label>First name<input id="first" disabled></label>
      <label>Last name<input id="last" readonly></label>
      <button id="save" disabled>Save</button><p role="status">Ready</p>
      <script>
        const events = ['navigate'];
        const firstInput = document.querySelector('#first');
        const lastInput = document.querySelector('#last');
        const save = document.querySelector('#save');
        document.addEventListener('DOMContentLoaded', () => setTimeout(() => { firstInput.disabled = false; }, 120));
        firstInput.oninput = () => {
          events.push('first:' + firstInput.value);
          setTimeout(() => { lastInput.readOnly = false; }, 120);
        };
        lastInput.oninput = () => {
          events.push('last:' + lastInput.value);
          setTimeout(() => { save.disabled = false; }, 120);
        };
        save.onclick = async () => {
          events.push('save');
          const first = document.querySelector('#first').value;
          const last = document.querySelector('#last').value;
          const result = await fetch('/effect/${scenario}', {
            method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ events, first, last })
          });
          if (result.ok) document.querySelector('[role="status"]').textContent = 'Saved ' + first + ' ' + last;
        };
      </script>`);
  });
  app.post('/effect/:scenario', async request => {
    const rows = submissions.get(request.params.scenario) || [];
    rows.push(request.body);
    submissions.set(request.params.scenario, rows);
    return { ok: true };
  });
  app.post('/callback', async request => { callback = request.body; return {}; });
  app.post('/testengine/internal/jobs/:id/start', async () => ({ status: 'running' }));
  app.post('/testengine/internal/jobs/:id/heartbeat', async request => ({ job_id: request.params.id, status: 'running', authorized: true }));
  app.post('/testengine/internal/jobs/:id/steps/:step/report', async request => {
    reports.push({ step: request.params.step, ...request.body });
    return { job_id: request.params.id, step_id: request.params.step, status: request.body.status, case_status: 'running', captures: request.body.captures || {} };
  });
  app.post('/testengine/internal/jobs/:id/complete', async request => {
    completion = request.body;
    return { job_id: request.params.id, status: request.body.status };
  });

  t.after(async () => {
    await app.close();
    await rm(directory, { recursive: true, force: true });
    for (const [key, value] of Object.entries(previousEnvironment)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });
  const base = await app.listen({ host: '127.0.0.1', port: 0 });
  process.env.ARTIFACT_ROOT = directory;
  process.env.TESTENGINE_SHARED_SECRET = 'linked-sections-fixture-secret';
  process.env.HELLOTEST_API_BASE_URL = base;

  // Import after configuring the private fixture, so queued reports and all
  // browser artifacts stay within this test rather than a running application.
  const { queueRunExecution, saveAcceptedRun } = await import('../../dist/lib/executor.js');
  const { executeQueuedJob } = await import('../../dist/lib/queueWorker.js');
  const { buildAcceptedRun } = await import('../../dist/lib/pipeline.js');
  const logger = { info() {}, error() {} };
  const savedSteps = [
    { id: 'navigate', order: 1, action: 'Open the form', expected_result: 'The application is ready for a new employee.', automation_code: 'await page.goto(params["r.fixture_url"], { waitUntil: "domcontentloaded" });' },
    { id: 'first', order: 2, action: 'Enter the first name', expected_result: 'The entered first name remains available for saving.', automation_code: 'await page.getByLabel("First name", { exact: true }).fill(params["t.first_name"]);' },
    { id: 'last', order: 3, action: 'Enter the last name', expected_result: 'The entered last name remains available for saving.', automation_code: 'await page.getByLabel("Last name", { exact: true }).fill(params["t.last_name"]);' },
    { id: 'save', order: 4, action: 'Save the form once', expected_result: 'The completed form is accepted by the application.', automation_code: 'await page.getByRole("button", { name: "Save", exact: true }).click();' },
    { id: 'assertion', order: 5, action: 'Verify the saved result', expected_result: 'The saved result contains the supplied full name.', automation_code: 'await expect(page.getByRole("status")).toHaveText(params["r.expected_summary"]);' }
  ].map(step => ({ ...step, step_type: 'web' }));
  const durableSnapshot = JSON.stringify(savedSteps);

  assert.equal(inspectExecutablePlan(savedSteps).length, 4, 'Build quality still requires assertions for each authored expectation');
  const prepared = await prepareExecutablePlan(JSON.parse(durableSnapshot));
  assert.deepEqual(prepared.issues, [], 'Run accepts every linked executable section without manufacturing assertions from prose');
  assert.deepEqual(prepared.steps, savedSteps, 'Run admission preserves the complete saved source');

  for (const mode of ['direct', 'queued']) {
    for (const shouldPass of [true, false]) {
      const scenario = `${mode}-${shouldPass ? 'pass' : 'fail'}`;
      await t.test(scenario, async () => {
        callback = undefined;
        completion = undefined;
        reports.length = 0;
        const envelope = {
          engine_run_id: scenario, hellotest_run_id: scenario,
          hellotest_test_case_id: `linked-${scenario}`, hellotest_test_case_title: 'Linked action sections',
          browser: 'chromium', headless: true, web_engine: { active: 'playwright' },
          environment: { base_url: `${base}/blank` }, run_timeout_seconds: 20, max_repair_attempts: 0,
          parameters_frozen: true, case_parameters: { 't.first_name': 'Ada', 't.last_name': 'Lovelace' },
          run_parameters: { fixture_url: `${base}/form/${scenario}`, expected_summary: shouldPass ? 'Saved Ada Lovelace' : 'Incorrect saved result' },
          timeouts: { assertion_timeout_ms: 400 },
          artifact_policy: { trace_mode: 'off', video_mode: 'off', screenshot_on_failure: false, screenshot_on_success: false, capture_console: false, capture_network: false },
          callback: { url: `${base}/callback`, signing_secret: 'linked-sections-callback-secret' },
          hooks: [{ id: 'setup', name: 'Setup case', scope: 'test', phase: 'pre', steps: [{
            id: 'setup-input', order: 1, step_type: 'web', action: 'Check the setup case inputs',
            source_case_context: { case_parameters: { 't.first_name': 'Grace' } },
            automation_code: 'expect(params["t.first_name"]).toBe("Grace"); expect(params["r.prior_capture"]).toBe("prior case output");'
          }] }],
          steps: JSON.parse(JSON.stringify(prepared.steps))
        };
        const capturedValues = { 'r.prior_capture': 'prior case output' };
        const expectedStatuses = { 'test:pre:setup:setup-input': 'passed', navigate: 'passed', first: 'passed', last: 'passed', save: 'passed', assertion: shouldPass ? 'passed' : 'failed' };
        let automationDetails;

        if (mode === 'direct') {
          await queueRunExecution(envelope, saveAcceptedRun(envelope, buildAcceptedRun(envelope)), logger, { capturedValues });
          assert.ok(callback, 'The direct executor emits its final case result');
          assert.equal(callback.case_result.status, shouldPass ? 'passed' : 'failed', callback.summary);
          assert.deepEqual(callback.case_result.logs.stepStatuses, expectedStatuses);
          automationDetails = callback.case_result.logs.stepAutomationDetails;
          if (!shouldPass) assert.match(callback.case_result.error, /toHaveText|Incorrect saved result/);
        } else {
          await executeQueuedJob({ id: scenario, test_case_title: envelope.hellotest_test_case_title, payload: envelope, runtime_state: { captured_values: capturedValues } }, 'linked-sections-worker', logger);
          assert.ok(completion, 'The queue worker reports its final case result');
          assert.equal(completion.status, shouldPass ? 'passed' : 'failed', completion.summary);
          assert.deepEqual(Object.fromEntries(reports.map(row => [row.step, row.status])), expectedStatuses);
          automationDetails = Object.fromEntries(reports.map(row => [row.step, row.automation_detail]));
          if (!shouldPass) assert.match(completion.error, /toHaveText|Incorrect saved result/);
        }

        assert.equal(visits.get(scenario), 1, 'Navigation is not replayed');
        assert.deepEqual(submissions.get(scenario), [{
          events: ['navigate', 'first:Ada', 'last:Lovelace', 'save'], first: 'Ada', last: 'Lovelace'
        }], 'The four authorized actions execute in order and submit exactly once, including on assertion failure');
        assert.equal(automationDetails.assertion.status, shouldPass ? 'passed' : 'failed');
        assert.ok(automationDetails.assertion.line_results.some(row => row.status === (shouldPass ? 'passed' : 'failed')),
          'The original executable assertion, including a real failure, remains in the line results');
        assert.equal(JSON.stringify(envelope.steps), durableSnapshot, 'Neither execution nor an assertion failure rewrites the saved instructions');
      });
    }
  }
  assert.equal(JSON.stringify(savedSteps), durableSnapshot);

  await t.test('queued Codegen loads the matching environment once and submits through the actual runner', async () => {
    const scenario = 'queued-codegen';
    const target = `${base}/form/${scenario}`;
    const recording = compilePlaywrightCodegen(`import { test, expect } from '@playwright/test';
      test('Save one name', async ({page}) => {
        await page.goto(${JSON.stringify(target)});
        await page.getByLabel('First name').fill('Ada');
        await page.getByLabel('Last name').fill('Lovelace');
        await page.getByRole('button', {name: 'Save'}).click();
        await expect(page.getByRole('status')).toHaveText('Saved Ada Lovelace');
      });`);
    assert.equal(recording.ready, true, JSON.stringify(recording.diagnostics));
    const envelope = {
      engine_run_id: scenario, hellotest_run_id: scenario, hellotest_test_case_id: 'queued-codegen-case', hellotest_test_case_title: 'Imported Codegen',
      browser: 'chromium', headless: true, web_engine: { active: 'playwright' }, environment: { base_url: target }, run_timeout_seconds: 15,
      max_repair_attempts: 0, timeouts: { assertion_timeout_ms: 1000 },
      artifact_policy: { trace_mode: 'off', video_mode: 'off', screenshot_mode: 'off' },
      steps: recording.sections.map((section, index) => ({ ...section, id: `codegen-${index+1}`, order: index+1 }))
    };
    completion = undefined;
    await executeQueuedJob({ id: scenario, test_case_title: envelope.hellotest_test_case_title, payload: envelope, runtime_state: {} }, 'linked-sections-worker', logger);
    assert.equal(completion?.status, 'passed', completion?.summary);
    assert.equal(visits.get(scenario), 1, 'The remote worker opens the Codegen start page exactly once.');
    assert.equal(submissions.get(scenario)?.length, 1);

    const resumedId = `${scenario}-resumed`;
    const entry = envelope.steps[0];
    const resumed = { ...envelope, engine_run_id: resumedId, steps: [entry,
      { id: 'observe-on-resume', order: 2, step_type: 'web', automation_code: 'await expect(page).toHaveTitle("Linked sections fixture");' }] };
    completion = undefined;
    await executeQueuedJob({ id: resumedId, test_case_title: resumed.hellotest_test_case_title, payload: resumed,
      runtime_state: { logs: { stepStatuses: { [entry.id]: 'passed' } } } }, 'linked-sections-worker', logger);
    assert.equal(completion?.status, 'passed', completion?.summary);
    assert.equal(visits.get(scenario), 2, 'A fresh resumed browser starts from its environment when the recorded entry is already complete.');
    assert.equal(submissions.get(scenario)?.length, 1);
  });

  await t.test('direct cancellation waits for the active browser trace', async () => {
    callback = undefined;
    const envelope = {
      engine_run_id: 'cancelled-navigation', hellotest_run_id: 'cancelled-navigation',
      hellotest_test_case_id: 'cancelled-case', hellotest_test_case_title: 'Cancelled navigation',
      browser: 'chromium', headless: true, web_engine: { active: 'playwright' },
      environment: { base_url: `${base}/blank` }, run_timeout_seconds: 20, max_repair_attempts: 0,
      artifact_policy: { trace_mode: 'retain-on-failure', video_mode: 'off', screenshot_on_failure: false, screenshot_on_success: false, capture_console: false, capture_network: false },
      callback: { url: `${base}/callback`, signing_secret: 'linked-sections-callback-secret' },
      steps: [
        { id: 'cancel-nav', order: 1, step_type: 'web', action: 'Open page', automation_code: 'await page.goto("/cancel-navigation");' },
        { id: 'later', order: 2, step_type: 'web', action: 'Later navigation', automation_code: 'await page.goto("/form/after-cancellation");' }
      ]
    };

    await queueRunExecution(envelope, saveAcceptedRun(envelope, buildAcceptedRun(envelope)), logger, { signal: cancellation.signal });

    assert.equal(cancellation.signal.aborted, true);
    assert.match(callback.case_result.error, /Browser execution cancelled by the fixture/);
    assert.equal(visits.has('after-cancellation'), false);
    const tracePath = `artifacts/${envelope.engine_run_id}/trace.zip`;
    assert.equal(callback.artifact_bundle.trace_path, tracePath);
    assert.ok((await stat(path.join(directory, tracePath))).size > 0);
  });
});
