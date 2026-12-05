import assert from 'node:assert/strict';
import test from 'node:test';
import Fastify from 'fastify';
import { createWebRunSession } from '../../dist/lib/webEngine.js';

test('saved Playwright replay uses the approved frontend route and retains the browser origin', { timeout: 30_000 }, async t => {
  const frontend = Fastify();
  const workerLoopback = Fastify();
  const keys = ['RECORDER_TARGET_ORIGIN_ALIASES', 'RECORDER_ALLOWED_PRIVATE_HOSTS'];
  const original = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  t.after(async () => {
    for (const key of keys) {
      if (original[key] === undefined) delete process.env[key];
      else process.env[key] = original[key];
    }
    await Promise.all([frontend.close(), workerLoopback.close()]);
  });

  let directRequests = 0;
  workerLoopback.get('/*', async () => {
    directRequests += 1;
    return 'Worker loopback';
  });
  const workerOrigin = await workerLoopback.listen({ host: '127.0.0.1', port: 0 });
  const publicOrigin = workerOrigin.replace('127.0.0.1', 'localhost');
  const publicUrl = `${publicOrigin}/login`;
  const visits = [];
  frontend.get('/login', async (request, reply) => {
    visits.push(request.headers.host);
    return reply.header('set-cookie', 'session=ready; Path=/; HttpOnly; SameSite=Lax').type('text/html').send(`
      <!doctype html><h1>HelloTest sign in</h1><output></output>
      <script>fetch('/identity').then(reply => reply.text()).then(identity => {
        document.querySelector('output').textContent = identity;
      });</script>`);
  });
  frontend.get('/identity', async request => `${request.headers.host} ${request.headers.cookie}`);
  frontend.get('/redirect', async (_request, reply) => reply.redirect(`${workerOrigin}/private`));
  const frontendOrigin = await frontend.listen({ host: '127.0.0.1', port: 0 });
  process.env.RECORDER_TARGET_ORIGIN_ALIASES = JSON.stringify({ [publicOrigin]: frontendOrigin });
  process.env.RECORDER_ALLOWED_PRIVATE_HOSTS = '';

  const savedStep = {
    id: 'open-login', order: 1, step_type: 'web', action: 'Open sign in',
    automation_code: `await page.goto(${JSON.stringify(publicUrl)});
      await expect(page.getByRole('heading', { name: 'HelloTest sign in' })).toBeVisible();
      expect(page.url()).toBe(${JSON.stringify(publicUrl)});
      await expect(page.locator('output')).toHaveText(${JSON.stringify(`${new URL(publicOrigin).host} session=ready`)});`
  };
  const run = createWebRunSession({
    engine_run_id: 'saved-playwright-frontend-route', browser: 'chromium', headless: true,
    web_engine: { active: 'playwright' }, environment: { base_url: publicUrl },
    run_timeout_seconds: 20, max_repair_attempts: 0, steps: [savedStep],
    artifact_policy: { trace_mode: 'off', video_mode: 'off', screenshot_on_success: false, screenshot_on_failure: false }
  });
  try {
    await run.start();
    const replay = await run.runStep(savedStep);
    assert.equal(replay.status, 'passed', replay.note);
    assert.equal(replay.web_detail.url, publicUrl);
    assert.deepEqual(visits, [new URL(publicOrigin).host]);

    const blocked = await run.runStep({
      id: 'blocked-loopback', order: 2, step_type: 'web', action: 'Follow fixture redirect',
      automation_code: `const response = await page.goto('/redirect');
        expect(response.status()).toBe(403);`
    });
    assert.equal(blocked.status, 'passed', blocked.note);
    assert.equal(directRequests, 0);
  } finally {
    await run.stop();
  }
});
