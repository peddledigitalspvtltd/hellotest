import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import { registerAutomationPlaywrightMcp } from '../../dist/lib/automationPlaywrightMcp.js';
import { registerAutomationVerification } from '../../dist/lib/automationVerification.js';

const require = createRequire(import.meta.url);
const automation = '../../../../services/automation/backend';
const { probeBrowserEntry } = require(`${automation}/lib/browser/automationBrowserEntry`);
const { connectPreviewBrowser } = require(`${automation}/lib/upstream/automationPreviewBrowser`);
const { buildWithUpstreamPlaywright } = require(`${automation}/lib/upstream/automationUpstreamEngineer`);
const { createBrowserParameterResolver } = require(`${automation}/lib/parameters/automationBrowserParameters`);
const { inspectExecutablePlan } = require(`${automation}/services/automationReadiness.service`);
const { verifyDraft } = require(`${automation}/lib/verification/automationDraftVerification`);

test('native browser preflight, build and isolated verification agree on a portable, scoped assertion', { timeout: 180_000 }, async t => {
  const app = Fastify();
  const directory = await mkdtemp(join(tmpdir(), 'hellotest-native-build-'));
  const previousAliases = process.env.RECORDER_TARGET_ORIGIN_ALIASES;
  t.after(async () => {
    if (previousAliases === undefined) delete process.env.RECORDER_TARGET_ORIGIN_ALIASES;
    else process.env.RECORDER_TARGET_ORIGIN_ALIASES = previousAliases;
    await app.close();
    await rm(directory, { recursive: true, force: true });
  });
  let pageRequests = 0;
  app.get('/login', async (_request, reply) => {
    pageRequests++;
    return reply.type('text/html').send('<!doctype html><title>Accounts</title><main><h1>Account access</h1><label>Email<input type="email"></label></main>');
  });
  await registerAutomationPlaywrightMcp(app, async () => {});
  await registerAutomationVerification(app, async () => {}, { artifactRoot: directory });
  const baseUrl = await app.listen({ host: '127.0.0.1', port: 0 });
  const origin = baseUrl.replace('127.0.0.1', 'localhost');
  const startUrl = `${origin}/login`;
  process.env.RECORDER_TARGET_ORIGIN_ALIASES = JSON.stringify({ [origin]: baseUrl });
  const engine = { base_url: baseUrl, config: { shared_secret: 'native-build-fixture-secret' } };
  await probeBrowserEntry({ integration: engine, startUrl });
  assert.equal(pageRequests, 1);

  const step = { id: 'login-heading', step_type: 'web', step_order: 1,
    action: 'Inspect the login heading', expected_result: '@r.heading is visible' };
  const resolver = createBrowserParameterResolver({ steps: [step], caseValues: { 'r.heading': 'Account access' } });
  const progress = [], saved = [];
  const onProgress = async event => { progress.push(event); };
  const assertAccess = async () => {};
  const browser = await connectPreviewBrowser({ integration: engine, startUrl }, {
    retryStartup: true, requireInspectionTools: true, beforeConnect: assertAccess, onProgress
  });
  const built = await buildWithUpstreamPlaywright({ steps: [step], browser, startUrl,
    parameterBindings: resolver.upstreamBindings(), validate: inspectExecutablePlan, assertAccess, onProgress,
    onSection: async update => { saved.push(update); }, complete: async ({ phase, prompt }) => {
      if (phase === 'upstream_browser_actor') {
        assert.match(prompt, /Account access/);
        return { done: true };
      }
      assert.equal(phase, 'upstream_source');
      return { automation_code: 'await expect(page.getByRole("heading", { name: params["r.heading"], exact: true })).toBeVisible();' };
    }
  });
  assert.equal(built.browser_evidence.live_validation.status, 'not_run');
  assert.equal(built.side_effects.browser_actions, 0);
  assert.equal(saved.length, 1);
  assert.match(saved[0].automation_code, /params\["r.heading"\]/);
  const verification = await verifyDraft({ steps: [{ ...step, automation_code: built.updates[0].automation_code }],
    engine, startUrl, resolver, assertAccess, onProgress, liveValidation: built.browser_evidence.live_validation });
  assert.equal(verification.status, 'passed', JSON.stringify(verification));
  assert.equal(verification.attempts, 1);
  assert.equal(pageRequests, 3, 'One preflight, one inspection and one fresh verification opened the fixture.');
});
