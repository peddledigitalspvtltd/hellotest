import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const file = new URL('../../backend/services/aiAutomationBuilder.service.js', import.meta.url), require = createRequire(file);
const { createBrowserParameterResolver } = require("../../backend/lib/parameters/automationBrowserParameters");
const source = await readFile(file, 'utf8'), database = { prepare: () => ({ all: async () => [], get: async () => null, run: async () => ({ changes: 1 }) }) };
const hostModule = { exports: {} };
new Function('require', 'module', 'exports', `${source}\nmodule.exports={buildRecorderStepCandidates,buildRecorderStepCandidate,createRecorderAutomationCode,buildFallbackRecorderMappings,orderRecorderCandidates};`)(id => {
 if (typeof id === 'string' && id.startsWith('./builder/')) return require('node:module').createRequire(require.resolve('@hellotest/automation/build'))(id);

  if (id.endsWith('/db') || id.endsWith('/obsDb')) return database;
  if (id === 'crypto' || id.endsWith('/testStepAutomation') || id.includes('/lib/recording/') || id.endsWith('/automationBrowserParameters')) return require(id);
  return {};
}, hostModule, hostModule.exports);
const host = hostModule.exports;

test('a newly recorded plan replays with observed locators when optional repository learning fails', { timeout: 30000 }, async t => {
  const server = createServer((_request, response) => {
    response.setHeader('Content-Type', 'text/html');
    response.end(`<!doctype html><label>Name<input id="name"></label><button disabled>Save</button><output></output>
      <script>
        const input = document.querySelector('input'), button = document.querySelector('button');
        input.addEventListener('input', () => setTimeout(() => { button.disabled = false; }, 250));
        button.addEventListener('click', () => { document.querySelector('output').textContent += input.value; });
      </script>`);
  });
  server.listen(0, '127.0.0.1');await once(server, 'listening');t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`, testCase = { id: 'case', project_id: 'project', app_type_id: 'app', automated: 'yes', automation_status: 'ready', title: 'Observed flow' };
  const actions = [{ index: 1, type: 'navigation', url: origin }, { index: 2, type: 'fill', locator: 'getByLabel("Name")', value: 'Recorded name' }, { index: 3, type: 'click', locator: 'getByRole("button", { name: "Save" })' }];
  let rows = [];
  const dependencies = {
    selectStepsForCase: { all: async () => rows }, selectCaseWithScope: { get: async () => testCase },
    loadAutomationParameterContext: async () => ({ runtime_parameter_values: {}, private_parameter_names: [] }),
    require: id => id.endsWith('automationBrowserParameters') ? { loadBrowserParameterResolver: async () => createBrowserParameterResolver({}) } : require(id),
    buildRecorderRepositoryModel: async input => {
      assert.equal(input.allowAiNaming, false);
      return { byActionIndex: new Map([[2, { reference: 'Unpersisted.Name', field_name: 'Name', locator: actions[1].locator }], [3, { reference: 'Unpersisted.Save', field_name: 'Save', locator: actions[2].locator }]]) };
    },
    ...host, inferAutomationStepType: require('../../../platform/backend/src/utils/testStepAutomation').inferAutomationStepType,
    normalizeGeneratedProgram: require("../../backend/lib/build/automationGeneratedProgram").normalizeGeneratedProgram,
    appendEvent: async () => {}, applyRecorderSteps: async ({ stepCandidates }) => {
      rows = stepCandidates.map((candidate, index) => ({ ...candidate, id: `step-${index}`, step_id: `step-${index}`, operation: 'created' }));return rows;
    },
    markTestCaseAutomationIncomplete: { run: async () => {} }, markTestCaseAutomationReady: { run: async () => {} },
    persistLearning: async () => { throw new Error('Repository storage is temporarily unavailable'); }, updateTransaction: async () => {}, normalizeText: value => value
  };
  const recorderFile=require.resolve('./builder/recorderImport');
  const recorderRequire=createRequire(recorderFile);
  const recorderPorts={...dependencies,exports:{},obsDb:database,db:database,testStepService:{},require:id=>{
    if(id.endsWith('/automationBrowserParameters'))return {loadBrowserParameterResolver:async()=>createBrowserParameterResolver({})};
    if(id.endsWith('/webRecorderPersistence.service'))return {persistWebRecorderPlan:({candidates})=>dependencies.applyRecorderSteps({stepCandidates:candidates})};
    return recorderRequire(id);
  }};
  const {finalizeRecorderBuild:finalize}=recorderRequire(recorderFile).createRecorderImport(recorderPorts);
  const result = await finalize({ testCase, session: { id: 'recording' }, createdBy: 'user', capturedActions: actions, capturedNetwork: [] });
  assert.equal(result.generated_step_count, 3);assert.equal(result.automation_status, 'ready');
  assert.ok(result.warnings.some(message => /repository learning/.test(message)));
  const executable = rows.map(row => row.automation_code).join('\n');
  assert.doesNotMatch(executable, /Unpersisted\./);
  assert.match(executable, /page\.getByLabel/);assert.match(executable, /page\.getByRole/);
  const artifactRoot = await mkdtemp(join(tmpdir(), 'hellotest-recorded-repository-'));
  process.env.ARTIFACT_ROOT = artifactRoot;
  if (process.env.CHROME_EXECUTABLE && !process.env.PLAYWRIGHT_EXECUTABLE_PATH) process.env.PLAYWRIGHT_EXECUTABLE_PATH = process.env.CHROME_EXECUTABLE;
  const { createWebRunSession } = await import('../../../../testengine/backend/dist/lib/webEngine.js');
  const playback = createWebRunSession({
    engine_run_id: 'recorded-repository-failure', browser: 'chromium', headless: true, web_engine: { active: 'playwright' },
    run_timeout_seconds: 15, max_repair_attempts: 0,
    artifact_policy: { trace_mode: 'off', video_mode: 'off', screenshot_on_failure: false, screenshot_on_success: false }, steps: []
  });
  t.after(async () => { await playback.stop(); await rm(artifactRoot, { recursive: true, force: true }); });
  await playback.start();
  for (const row of rows) {
    const replay = await playback.runStep({ ...row, order: row.step_order });
    assert.equal(replay.status, 'passed', replay.note);
  }
  const verified = await playback.runStep({
    id: 'verify', order: 4, step_type: 'web', action: 'Verify that Save handled the recorded name once',
    automation_code: 'await expect(page.locator("output")).toHaveText("Recorded name");'
  });
  assert.equal(verified.status, 'passed', verified.note);
});
