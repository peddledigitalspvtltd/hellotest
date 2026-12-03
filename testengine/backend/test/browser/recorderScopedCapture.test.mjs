import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import { registerRecorderRoutes } from '../../dist/lib/recorder.js';

test('recorder preserves shadow target, nested native frame ownership and popup chronology', { timeout: 30_000 }, async t => {
  const app = Fastify();
  let ready;
  const detailIsReady = new Promise(resolve => { ready = resolve; });
  app.get('/', async (_request, reply) => reply.type('text/html').send(`<!doctype html><title>Scoped recorder fixture</title>
    <iframe id="workspace" src="/workspace" style="position:absolute;left:20px;top:20px;width:430px;height:210px;border:0"></iframe>
    <button data-testid="open-popup" style="position:absolute;left:20px;top:250px" onclick="window.open('/popup')">Open popup</button>`));
  app.get('/workspace', async (_request, reply) => reply.type('text/html').send(`<!doctype html>
    <iframe id="details" src="/details" style="position:absolute;left:10px;top:10px;width:360px;height:170px;border:0"></iframe>`));
  app.get('/details', async (_request, reply) => reply.type('text/html').send(`<!doctype html>
    <div data-cy="shipping" style="position:absolute;left:0;top:0"></div>
    <div data-cy="billing" style="position:absolute;left:0;top:80px"></div>
    <script>
      for (const host of document.querySelectorAll('[data-cy]')) {
        const shadow = host.attachShadow({ mode: 'open' });
        shadow.innerHTML = '<input data-test="city" aria-label="City">';
      }
      fetch('/ready', { method: 'POST' });
    </script>`));
  app.get('/popup', async (_request, reply) => reply.type('text/html').send('<!doctype html><title>Popup fixture</title>'));
  app.post('/ready', async () => { ready(); return { ready: true }; });
  await registerRecorderRoutes(app);
  const origin = await app.listen({ host: '127.0.0.1', port: 0 });
  t.after(() => app.close());

  const started = await app.inject({ method: 'POST', url: '/api/v1/recorder/sessions', payload: {
    start_url: origin + '/', purpose: 'automation-recording', recorder_mode: 'remote'
  } });
  assert.equal(started.statusCode, 202, started.body);
  const session = started.json();
  const route = `/api/v1/recorder/sessions/${session.id}`;
  const headers = { 'x-hellotest-recorder-token': new URL(session.live_view_path, origin).searchParams.get('token') };
  const input = async payload => {
    const result = await app.inject({ method: 'POST', url: route + '/input', headers, payload });
    assert.equal(result.statusCode, 200, result.body);
  };

  await detailIsReady;
  await input({ type: 'click', x: 55, y: 120 });
  await input({ type: 'type', text: 'Austin' });
  await input({ type: 'press', key: 'Tab' });
  await input({ type: 'click', x: 55, y: 260 });
  let popupId;
  for (let attempt = 0; attempt < 80; attempt++) {
    const response = await app.inject({ method: 'GET', url: route + '/tabs', headers });
    popupId = response.json().tabs?.find(tab => tab.title === 'Popup fixture')?.id;
    if (popupId) break;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  assert.ok(popupId);
  const activated = await app.inject({ method: 'POST', url: route + '/tabs/activate', headers, payload: { page_id: popupId } });
  assert.equal(activated.statusCode, 200, activated.body);
  const stopped = await app.inject({ method: 'POST', url: route + '/stop', headers });
  assert.equal(stopped.statusCode, 200, stopped.body);
  const { actions } = stopped.json();
  const fill = actions.find(action => ['fill', 'change'].includes(action.type));
  assert.deepEqual(fill?.frame_path, ['#workspace', '#details'], JSON.stringify(actions));
  assert.equal(fill.frame_scope, 'child');
  assert.equal(fill.frame_url, origin + '/details');
  assert.equal(fill.url, origin + '/');
  assert.equal(fill.locator, '[data-cy="billing"] [data-test="city"]');
  assert.equal(fill.value, 'Austin');
  assert.equal(fill.unverified_target, undefined);

  const scopedClick = actions.find(action => action.type === 'click' && action.source === 'page-recorder' && action.frame_scope === 'child');
  const remoteClick = actions.find(action => action.source === 'remote-control' && action.type === 'click' && action.remote_input_id === scopedClick?.remote_input_id);
  assert.ok(scopedClick?.remote_input_id);
  assert.equal(remoteClick?.unverified_target, true);
  assert.deepEqual(scopedClick.frame_path, fill.frame_path);

  const popup = actions.find(action => action.type === 'tab' && action.text === 'Tab opened' && action.opener_page_id);
  assert.equal(popup?.opener_page_id, fill.page_id, JSON.stringify(actions));
  const opensPopup = actions.find(action => action.source === 'page-recorder' && action.locator === 'getByTestId("open-popup")');
  assert.ok(opensPopup?.index < popup.index, 'native opener evidence must not reorder the popup before the click');
  assert.equal(actions.find(action => action.page_id === popupId && action.text === 'Tab activated')?.source, 'remote-control');
  assert.equal(actions.some(action => action.text === 'Tab closed'), false, 'Stopping should not save recorder browser teardown as application behavior');
});

test('login capture falls through to a test attribute when its preferred CSS ID moves to a different control', { timeout: 30_000 }, async t => {
  const app = Fastify();
  let loaded;
  const pageReady = new Promise(resolve => { loaded = resolve; });
  app.get('/login', async (_request, reply) => reply.type('text/html').send(`<!doctype html><title>Login</title>
    <form><label for="login-email">Email <span aria-hidden="true">*</span></label>
      <input id="login-email" type="email" name="email" data-testid="email-field" style="position:absolute;top:24px;left:10px;width:180px;height:30px">
    </form><script>
      const email = document.querySelector('#login-email');
      email.addEventListener('click', () => {
        email.id = 'editable-email';
        const decoy = document.createElement('input');
        decoy.type = 'email';
        decoy.id = 'login-email';
        document.body.append(decoy);
      }, { once: true });
      fetch('/ready', {method: 'POST'});
    </script>`));
  app.post('/ready', async () => { loaded(); return { ready: true }; });
  await registerRecorderRoutes(app);
  const origin = await app.listen({ host: '127.0.0.1', port: 0 });
  t.after(() => app.close());

  const started = await app.inject({ method: 'POST', url: '/api/v1/recorder/sessions', payload: {
    start_url: origin + '/login', purpose: 'automation-recording', recorder_mode: 'remote'
  } });
  assert.equal(started.statusCode, 202, started.body);
  const session = started.json();
  const route = `/api/v1/recorder/sessions/${session.id}`;
  const headers = { 'x-hellotest-recorder-token': new URL(session.live_view_path, origin).searchParams.get('token') };
  await pageReady;
  const clicked = await app.inject({ method: 'POST', url: route + '/input', headers, payload: { type: 'click', x: 65, y: 37 } });
  assert.equal(clicked.statusCode, 200, clicked.body);
  const stopped = await app.inject({ method: 'POST', url: route + '/stop', headers });
  assert.equal(stopped.statusCode, 200, stopped.body);
  const { actions } = stopped.json();
  const click = actions.find(action => action.type === 'click' && action.source === 'page-recorder');
  assert.equal(click?.locator, 'getByTestId("email-field")', JSON.stringify(actions));
  assert.equal(click.locator_origin, 'playwright-codegen');
  assert.ok(click.locator_alternatives?.includes('input[name="email"]'), 'An independently verified form locator survives serialization.');
  assert.ok(!click.locator_alternatives.includes('input#login-email'), 'A reused ID cannot become an alternative.');
  assert.equal(click.unverified_target, undefined);
});
