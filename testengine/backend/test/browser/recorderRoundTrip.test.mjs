import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import { chromium } from 'playwright';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import { recorderInitScript, registerRecorderRoutes } from '../../dist/lib/recorder.js';
import { createPlaywrightCodeBindings } from '../../dist/lib/playwrightBindings.js';
import { createWebRunSession } from '../../dist/lib/webEngine.js';

const builderFile = new URL('../../../../services/automation/backend/services/aiAutomationBuilder.service.js', import.meta.url);
const require = createRequire(builderFile), builderSource = await readFile(builderFile, 'utf8');
const database = { prepare: () => ({ get: async () => null, all: async () => [], run: async () => ({ changes: 1 }) }) };
const sandbox = { module: { exports: {} }, exports: {}, process, URL, Buffer, setTimeout, clearTimeout, console, require: id => {
 if (typeof id === 'string' && id.startsWith('./builder/')) return require('node:module').createRequire(require.resolve('@hellotest/automation/build'))(id);

  if (id.endsWith('/db') || id.endsWith('/obsDb')) return database;
  if (id === 'crypto' || ['/testStepAutomation', '/automationBrowserParameters', '/automationRecorderActions', '/automationRecorderReplayPlan', '/automationRecordedProgram'].some(suffix => id.endsWith(suffix))) return require(id);
  return {};
} };
vm.runInNewContext(`${builderSource}\nmodule.exports={normalizeCapturedActions,buildRecorderStepCandidates,buildRecorderStepCandidate,createRecorderAutomationCode};`, sandbox);
const host = sandbox.module.exports;
const { playwrightRepositoryLocatorExpression } = await import('../../../../services/automation/shared/automationProgramCompatibility.mjs');
const repositoryModel = { locatorExpression: playwrightRepositoryLocatorExpression };
const { createBrowserParameterResolver } = require('../lib/parameters/automationBrowserParameters');
const { bindRecorderParameterCandidates } = require('../lib/recording/automationRecorderParameters');
const { resolveRecordedTarget } = await import('../../dist/lib/recordedLocatorResolution.js');
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;

// These direct-source fixtures verify recorded data and browser events. The
// managed playback fixture below traverses the TestEngine bindings themselves.
function replaySource(page, bindings, source, params = {}) {
  const web = {
    waitForRecordedReadiness: () => page.waitForLoadState('domcontentloaded'),
    resolveRecordedTarget: candidates => resolveRecordedTarget(candidates, 5000, bindings.countRecordedLocator),
    waitForRecordedTarget: async (target, condition) => {
      await target.waitFor({ state: condition === 'attached' ? 'attached' : 'visible' });
      if (condition === 'visible-enabled') await bindings.expect(target).toBeEnabled();
      if (condition === 'editable') await bindings.expect(target).toBeEditable();
    }
  };
  return new AsyncFunction('page', 'web', 'params', source)(bindings.page, web, params);
}

for (const mode of ['remote', 'local']) test(`${mode} recorder stops with the final input and its parameterized source replays in a fresh browser`, { timeout: 30000 }, async t => {
  const app = Fastify();
  app.get('/form', async (_req, reply) => reply.type('text/html').send('<!doctype html><title>Recorder fixture</title><label>Name<input autofocus id="name" data-testid="fixture-name"></label>'));
  await registerRecorderRoutes(app);
  const origin = await app.listen({ host: '127.0.0.1', port: 0 });t.after(() => app.close());
  const started = await app.inject({ method: 'POST', url: '/api/v1/recorder/sessions', payload: { start_url: `${origin}/form`, purpose: 'automation-recording', recorder_mode: mode } });
  assert.equal(started.statusCode, 202, started.body);
  const session = started.json(), token = new URL(session.live_view_path, origin).searchParams.get('token');
  const headers = { 'x-hellotest-recorder-token': token };
  // Navigation starts asynchronously. Wait for the actual fixture page and
  // use a screenshot round trip so the browser has processed its autofocus.
  let loaded = false;
  for (let attempt = 0; attempt < 80; attempt++) {
    const tabs = (await app.inject({ method: 'GET', url: `/api/v1/recorder/sessions/${session.id}/tabs`, headers })).json();
    if (tabs.tabs?.some(tab => tab.title === 'Recorder fixture')) { loaded = true;break; }
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  assert.equal(loaded, true);
  const clicked = await app.inject({ method: 'POST', url: `/api/v1/recorder/sessions/${session.id}/input`, headers, payload: { type: 'click', x: 100, y: 15 } });
  assert.equal(clicked.statusCode, 200, clicked.body);
  const firstInput = await app.inject({ method: 'POST', url: `/api/v1/recorder/sessions/${session.id}/input`, headers, payload: { type: 'type', text: '  Final ' } });
  assert.equal(firstInput.statusCode, 200, firstInput.body);
  let firstNormalizedFill;
  for (let attempt = 0; attempt < 80; attempt++) {
    const recording = (await app.inject({ method: 'GET', url: `/api/v1/recorder/sessions/${session.id}`, headers })).json();
    firstNormalizedFill = recording.actions.find(action => ['fill', 'change'].includes(action.type) && action.locator_origin === 'playwright-codegen');
    if (firstNormalizedFill) break;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  assert.ok(firstNormalizedFill, 'The first typing burst must be normalized before recording the next one.');
  const typed = await app.inject({ method: 'POST', url: `/api/v1/recorder/sessions/${session.id}/input`, headers, payload: { type: 'type', text: 'recorded input  ' } });
  assert.equal(typed.statusCode, 200, typed.body);
  const stopped = await app.inject({ method: 'POST', url: `/api/v1/recorder/sessions/${session.id}/stop`, headers });
  assert.equal(stopped.statusCode, 200, stopped.body);
  const capture = stopped.json(), fill = capture.actions.find(action => action.type === 'fill' || action.type === 'change');
  assert.equal(capture.status, 'stopped');assert.ok(fill, JSON.stringify(capture.actions));assert.equal(fill.value, '  Final recorded input  ');
  assert.equal(fill.locator, 'getByTestId("fixture-name")');
  assert.equal(fill.locator_origin, 'playwright-codegen');
  assert.deepEqual(capture.actions.filter(action => ['fill', 'change'].includes(action.type)).map(action => action.index), [firstNormalizedFill.index]);
  const actions = host.normalizeCapturedActions(capture.actions), resolver = createBrowserParameterResolver({ caseValues: { 't.name': '  Changed playback input  ' } });
  const bound = bindRecorderParameterCandidates({ actions, candidates: host.buildRecorderStepCandidates(actions, repositoryModel), resolver,
    parameterBindings: [{ source_action_index: fill.index, parameter_reference: '@t.name' }], rebuildCandidate: (action, order) => host.buildRecorderStepCandidate(action, order, repositoryModel) });
  const source = host.createRecorderAutomationCode(bound.candidates);
  assert.match(source, /@t.name/);assert.doesNotMatch(source, /Final recorded input|Changed playback input/);
  const browser = await chromium.launch({ headless: true });t.after(() => browser.close());
  const page = await browser.newPage();
  const bindings = createPlaywrightCodeBindings(page, { interpolate: value => value.replaceAll('@t.name', '  Changed playback input  '), resolveLocator: value => value, resolveUrl: value => value });
  await replaySource(page, bindings, source);
  assert.equal(await page.locator('#name').inputValue(), '  Changed playback input  ');
  const reread = (await app.inject({ method: 'GET', url: `/api/v1/recorder/sessions/${session.id}`, headers })).json();
  assert.equal(reread.actions.find(action => action.index === fill.index).value, '  Final recorded input  ', 'stopped capture remains available for a failed save retry');
});

for (const mode of ['local', 'remote']) test(`${mode} Codegen replay leaves application-driven scrolling with the original action`, { timeout: 30_000 }, async t => {
  const app = Fastify();
  const positions = [];
  app.get('/motion', (_request, reply) => reply.type('text/html').send(`<!doctype html><title>Scroll fixture</title>
    <style>body{margin:0;min-height:2000px}button{position:fixed;top:16px;left:16px;height:36px;width:160px}</style>
    <button id="reveal" data-testid="reveal-content">Reveal details</button>
    <script>
      addEventListener('scroll', () => fetch('/position/' + scrollY, {method:'POST'}));
      document.querySelector('button').onclick = () => {
        scrollTo({top:850, behavior:'instant'});
        setTimeout(() => scrollTo({top:0, behavior:'instant'}), 300);
      };
    </script>`));
  app.post('/position/:y', request => { positions.push(Number(request.params.y)); return { ok: true }; });
  await registerRecorderRoutes(app);
  const origin = await app.listen({ host: '127.0.0.1', port: 0 });
  let browser;
  let stop;
  t.after(async () => { try { await browser?.close(); await stop?.(); } finally { await app.close(); } });
  const started = await app.inject({ method: 'POST', url: '/api/v1/recorder/sessions', payload: {
    start_url: `${origin}/motion`, purpose: 'automation-recording', recorder_mode: mode
  } });
  assert.equal(started.statusCode, 202, started.body);
  const session = started.json(), route = `/api/v1/recorder/sessions/${session.id}`;
  const headers = { 'x-hellotest-recorder-token': new URL(session.live_view_path, origin).searchParams.get('token') };
  stop = () => app.inject({ method: 'POST', url: route + '/stop', headers });
  const waitFor = async check => {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (await check()) return;
      await new Promise(resolve => setTimeout(resolve, 30));
    }
    assert.fail('The controlled browser did not finish the expected fixture action.');
  };
  await waitFor(async () => (await app.inject({ method: 'GET', url: route + '/tabs', headers })).json().tabs
    ?.some(tab => tab.title === 'Scroll fixture'));
  const clicked = await app.inject({ method: 'POST', url: route + '/input', headers, payload: { type: 'click', x: 70, y: 35 } });
  assert.equal(clicked.statusCode, 200, clicked.body);
  await waitFor(() => positions.length >= 2);
  const stopped = await stop();
  stop = undefined;
  assert.equal(stopped.statusCode, 200, stopped.body);
  const actions = stopped.json().actions;
  assert.ok(actions.some(action => action.type === 'click' && action.locator_origin === 'playwright-codegen'));
  assert.equal(actions.some(action => action.type === 'scroll'), false, JSON.stringify(actions));
  const candidates = host.buildRecorderStepCandidates(host.normalizeCapturedActions(actions), repositoryModel);
  const source = host.createRecorderAutomationCode(candidates);
  assert.doesNotMatch(source, /scrollTo|mouse\.wheel/);

  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  const bindings = createPlaywrightCodeBindings(page, { interpolate: value => value, resolveLocator: value => value, resolveUrl: value => value });
  await replaySource(page, bindings, source);
  await waitFor(() => positions.length >= 4);
  assert.deepEqual(positions, [850, 0, 850, 0]);
});

for (const mode of ['local', 'remote']) test(`${mode} password recording uses a required private input and keeps Enter as a keypress`, { timeout: 30000 }, async t => {
  const app = Fastify();
  let submissions = 0;
  app.get('/form', async (_request, reply) => reply.type('text/html').send(
    '<!doctype html><title>Private recorder fixture</title><form action="/saved"><label>Sign-in key<input id="field-1" type="password" autofocus></label><button>Continue</button></form>'));
  app.get('/saved', async (_request, reply) => {
    submissions++;
    return reply.type('text/html').send('<!doctype html><h1>Signed in</h1>');
  });
  await registerRecorderRoutes(app);
  const origin = await app.listen({ host: '127.0.0.1', port: 0 });
  t.after(() => app.close());
  const started = await app.inject({ method: 'POST', url: '/api/v1/recorder/sessions', payload: {
    start_url: origin + '/form', purpose: 'automation-recording', recorder_mode: mode
  } });
  assert.equal(started.statusCode, 202, started.body);
  const session = started.json();
  const sessionPath = '/api/v1/recorder/sessions/' + session.id;
  const headers = { 'x-hellotest-recorder-token': new URL(session.live_view_path, origin).searchParams.get('token') };
  let loaded = false;
  for (let attempt = 0; attempt < 80; attempt++) {
    const tabs = (await app.inject({ method: 'GET', url: sessionPath + '/tabs', headers })).json();
    if (tabs.tabs?.some(tab => tab.title === 'Private recorder fixture')) {
      loaded = true;
      break;
    }
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  assert.ok(loaded);

  const recordedValue = 'fixture-capture-only';
  for (const payload of [{ type: 'type', text: recordedValue }, { type: 'press', key: 'Enter' }]) {
    const input = await app.inject({ method: 'POST', url: sessionPath + '/input', headers, payload });
    assert.equal(input.statusCode, 200, input.body);
  }
  const stopped = await app.inject({ method: 'POST', url: sessionPath + '/stop', headers });
  assert.equal(stopped.statusCode, 200, stopped.body);
  const actions = host.normalizeCapturedActions(stopped.json().actions);
  const fill = actions.find(action => action.type === 'fill' || action.type === 'change');
  assert.equal(fill?.private_input, true);
  assert.equal(fill.locator, 'input#field-1');
  assert.equal(stopped.json().actions.find(action => action.index === fill.index)?.locator_origin, undefined);
  const bound = bindRecorderParameterCandidates({
    actions,
    candidates: host.buildRecorderStepCandidates(actions, repositoryModel),
    resolver: createBrowserParameterResolver(),
    rebuildCandidate: (action, order) => host.buildRecorderStepCandidate(action, order, repositoryModel)
  });
  const [key] = bound.requiredPrivateParameterNames;
  assert.equal(bound.requiredPrivateParameterNames.length, 1);
  assert.match(key, /^r\.recorded_secret_/);
  const source = host.createRecorderAutomationCode(bound.candidates);
  assert.ok(!source.includes(recordedValue));
  assert.match(source, /await target\.press\("Enter"\)/);
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  const execute = async params => {
    const bindings = createPlaywrightCodeBindings(page, {
      interpolate: value => value.replaceAll('@' + key, params[key] || ''),
      resolveLocator: value => value,
      resolveUrl: value => value
    });
    return replaySource(page, bindings, source, params);
  };
  const recordedSubmissions = submissions;
  await assert.rejects(execute({}), /private Run Param/);
  assert.equal(submissions, recordedSubmissions);
  await execute({ [key]: 'fixture-playback-only' });
  await page.waitForURL(url => url.origin === origin && url.pathname === '/saved');
  assert.equal(submissions, recordedSubmissions + 1);
});

for (const activationKey of ['Enter', 'Space']) test(`recorded ${activationKey} submits once in a fresh browser without lifecycle Tab or duplicate navigation`, { timeout: 30000 }, async t => {
  const app = Fastify(); let submissions = 0;
  app.get('/form', async (_req, reply) => reply.type('text/html').send('<!doctype html><title>Submit fixture</title><form action="/saved"><label>Name<input autofocus id="name" name="name"></label><button>Save</button></form>'));
  app.get('/saved', async (_req, reply) => { submissions++; return reply.type('text/html').send('<!doctype html><title>Saved fixture</title><h1>Saved</h1>'); });
  await registerRecorderRoutes(app);
  const origin = await app.listen({ host: '127.0.0.1', port: 0 }); t.after(() => app.close());
  const started = await app.inject({ method: 'POST', url: '/api/v1/recorder/sessions', payload: { start_url: `${origin}/form`, purpose: 'automation-recording', recorder_mode: 'remote' } });
  assert.equal(started.statusCode, 202, started.body);
  const session = started.json(), headers = { 'x-hellotest-recorder-token': new URL(session.live_view_path, origin).searchParams.get('token') };
  for (let attempt = 0; attempt < 100; attempt++) {
    const tabs = (await app.inject({ method: 'GET', url: `/api/v1/recorder/sessions/${session.id}/tabs`, headers })).json();
    if (tabs.tabs?.some(tab => tab.title === 'Submit fixture')) break;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  for (const payload of [{ type: 'click', x: 100, y: 15 }, { type: 'type', text: 'Saved account' }, ...(activationKey === 'Space' ? [{ type: 'press', key: 'Tab' }] : []), { type: 'press', key: activationKey }]) {
    const result = await app.inject({ method: 'POST', url: `/api/v1/recorder/sessions/${session.id}/input`, headers, payload });
    assert.equal(result.statusCode, 200, result.body);
  }
  for (let attempt = 0; attempt < 100; attempt++) {
    const tabs = (await app.inject({ method: 'GET', url: `/api/v1/recorder/sessions/${session.id}/tabs`, headers })).json();
    if (tabs.tabs?.some(tab => tab.title === 'Saved fixture')) break;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  const stopped = await app.inject({ method: 'POST', url: `/api/v1/recorder/sessions/${session.id}/stop`, headers });
  assert.equal(stopped.statusCode, 200, stopped.body);
  const actions = host.normalizeCapturedActions(stopped.json().actions);
  const candidates = host.buildRecorderStepCandidates(actions, repositoryModel);
  const source = host.createRecorderAutomationCode(candidates);
  assert.equal((source.match(new RegExp(`target\\.press\\("${activationKey}"\\)`, 'g')) || []).length, 1, source);
  assert.equal((source.match(/keyboard\.press\("Tab"\)/g) || []).length, activationKey === 'Space' ? 1 : 0, source);
  assert.equal(candidates.filter(candidate => candidate.keyword === 'page.waitForURL').length, 1, source);
  assert.equal(submissions, 1, JSON.stringify(actions));
  const browser = await chromium.launch({ headless: true }); t.after(() => browser.close());
  const page = await browser.newPage();
  const bindings = createPlaywrightCodeBindings(page, { interpolate: value => value, resolveLocator: value => value, resolveUrl: value => value });
  await replaySource(page, bindings, source);
  assert.equal(await page.locator('h1').innerText(), 'Saved');
  assert.equal(submissions, 2, 'Playback must submit once, without another goto to the observed result route');
});

test('the live viewer replays shadow scroll and input in an iframe, plus owned popup switching and closure', { timeout: 45000 }, async t => {
  const app = Fastify();
  const savedValues = [];
  let profileReady = false;
  let receiptClicks = 0;
  const receiptNotes = [];
  const pointerEvents = [];
  const pointerClickCounts = [];
  let returnedToStart = 0;
  let stopRecorder;
  let viewer;
  let playback;
  app.get('/start', async (_request, reply) => reply.type('text/html').send(`<!doctype html><title>Scoped start</title>
    <style>body{margin:0}iframe{display:block;width:400px;height:80px;border:0}button{width:160px;height:30px}</style>
    <iframe id="profile-frame" src="/profile" title="Profile"></iframe>
    <button id="open-receipt" onclick="window.open('/receipt','receipt','popup,width=320,height=220')">Open receipt</button>
    <button id="open-auto" onclick="window.open('/receipt?auto=1','automatic','popup,width=320,height=220')">Open auto-close receipt</button>
    <button id="continue" onclick="fetch('/continue',{method:'POST'})">Continue</button>`));
  app.get('/profile', async (_request, reply) => reply.type('text/html').send(`<!doctype html><style>body{margin:0}</style>
    <contact-card id="profile-card"></contact-card><script>
      const root = document.querySelector('contact-card').attachShadow({ mode:'open' });
      root.innerHTML = '<style>input,button{display:block;height:26px;width:160px;box-sizing:border-box}#history{position:absolute;left:180px;top:4px;width:130px;height:65px;overflow:auto}</style><input name="contact" aria-label="Contact"><button id="save-contact">Save contact</button><div id="history"><div style="height:300px">Contact history</div></div>';
      root.querySelector('button').onclick = () => fetch('/save-contact', {method:'POST',body:root.querySelector('input').value});
      fetch('/profile-ready');
    </script>`));
  app.get('/profile-ready', async () => { profileReady = true; return { ready: true }; });
  app.post('/save-contact', async request => { savedValues.push(request.body); return { saved: true }; });
  app.get('/receipt', async (request, reply) => reply.type('text/html').send(`<!doctype html><title>${request.query.auto ? 'Auto-close receipt' : 'Owned receipt'}</title>
    <style>body{margin:0}button{display:block;width:160px;height:30px}</style><button id="confirm" onclick="fetch('/confirm',{method:'POST'})${request.query.auto ? '.then(() => window.close())' : ''}">Confirm receipt</button>
    <button id="pointer" onclick="fetch('/pointer-click/'+event.detail,{method:'POST'})" oncontextmenu="event.preventDefault(); fetch('/pointer/right',{method:'POST'})" ondblclick="fetch('/pointer/double',{method:'POST'})">Pointer actions</button>
    <input id="receipt-note" aria-label="Receipt note" style="height:25px;width:160px" onchange="fetch('/receipt-note',{method:'POST',body:this.value})">`));
  app.post('/confirm', async () => { receiptClicks++; return { ok: true }; });
  app.post('/receipt-note', async request => { receiptNotes.push(request.body); return { ok: true }; });
  app.post('/pointer/:kind', async request => { pointerEvents.push(request.params.kind); return { ok: true }; });
  app.post('/pointer-click/:count', async request => { pointerClickCounts.push(request.params.count); return { ok: true }; });
  app.post('/continue', async () => { returnedToStart++; return { ok: true }; });
  await registerRecorderRoutes(app);
  const origin = await app.listen({ host: '127.0.0.1', port: 0 });
  t.after(async () => {
    try { await viewer?.close(); await playback?.stop('passed'); }
    finally {
      try { await stopRecorder?.(); }
      finally { await app.close(); }
    }
  });
  const start = await app.inject({ method: 'POST', url: '/api/v1/recorder/sessions', payload: {
    start_url: `${origin}/start`, purpose: 'automation-recording', recorder_mode: 'remote'
  } });
  assert.equal(start.statusCode, 202, start.body);
  const recorded = start.json(), sessionPath = `/api/v1/recorder/sessions/${recorded.id}`;
  const headers = { 'x-hellotest-recorder-token': new URL(recorded.live_view_path, origin).searchParams.get('token') };
  const post = async (path, payload) => {
    const result = await app.inject({ method: 'POST', url: sessionPath + path, headers, ...(payload ? { payload } : {}) });
    assert.equal(result.statusCode, 200, result.body);
    return result.json();
  };
  stopRecorder = () => app.inject({ method: 'POST', url: sessionPath + '/stop', headers });
  const waitFor = async (lookup, message) => {
    const deadline = Date.now() + 4_000;
    while (Date.now() < deadline) {
      const value = await lookup();
      if (value) return value;
      await new Promise(resolve => setTimeout(resolve, 30));
    }
    assert.fail(message);
  };
  const tabNamed = title => waitFor(async () => (await app.inject({ method: 'GET', url: sessionPath + '/tabs', headers })).json().tabs
    ?.find(tab => tab.title === title), `Recorder should see ${title}`);
  const top = await tabNamed('Scoped start');
  await waitFor(() => profileReady, 'The iframe mounted its shadow control');
  await post('/input', { type: 'scroll', x: 220, y: 30, delta_x: 0, delta_y: 120 });
  await waitFor(async () => (await app.inject({ method: 'GET', url: sessionPath, headers })).json().actions
    ?.some(action => action.type === 'scroll' && action.source === 'page-recorder'), 'A wheel-first scroll should stay inside the shadow root');
  await post('/input', { type: 'click', x: 65, y: 12 });
  await post('/input', { type: 'type', text: 'captured contact' });
  await post('/input', { type: 'click', x: 65, y: 41 });
  await waitFor(() => savedValues.length === 1, 'Record the child frame action before switching');
  await post('/input', { type: 'click', x: 65, y: 94 });
  const popup = await tabNamed('Owned receipt');
  await post('/input', { type: 'click', x: 235, y: 94 });
  const automatic = await tabNamed('Auto-close receipt');
  viewer = await chromium.launch({ headless: true });
  const viewerPage = await viewer.newPage();
  const errors = [];
  viewerPage.on('pageerror', error => errors.push(error.message));
  await viewerPage.goto(new URL(recorded.live_view_path, origin).href);
  const picker = viewerPage.getByRole('combobox', { name: 'Browser tab', exact: true });
  const canvas = viewerPage.locator('#screen');
  const atViewport = y => canvas.evaluate((element, y) => {
    const rect = element.getBoundingClientRect();
    return { x: 65 * rect.width / element.width, y: y * rect.height / element.height };
  }, y);
  const visibleTab = async title => {
    const tab = await tabNamed(title);
    await picker.selectOption(tab.id);
    await viewerPage.waitForFunction(() => document.getElementById('statusText').textContent === 'Live', null, {timeout:5_000});
    await canvas.click({ position: await atViewport(12) });
    return tab;
  };
  await visibleTab('Owned receipt');
  await canvas.click({ position: await atViewport(72) });
  await viewerPage.keyboard.type('Window note');
  await canvas.click({ position: await atViewport(44), button: 'right' });
  await canvas.dblclick({ position: await atViewport(44) });
  await waitFor(() => receiptClicks === 1, 'Record the popup action');
  await waitFor(() => receiptNotes.length === 1, 'Record the final popup input after leaving the field');
  await waitFor(() => pointerEvents.length === 2, 'Record right and double-click input in viewer order');
  await viewerPage.waitForFunction(() => document.getElementById('statusText').textContent === 'Live', null, {timeout:5_000});
  await viewerPage.getByRole('button', { name: 'Close tab', exact: true }).click();
  const liveTabs = () => app.inject({ method: 'GET', url: sessionPath + '/tabs', headers }).then(result => result.json().tabs);
  await waitFor(async () => {
    const tabs = await liveTabs();
    return !tabs.some(tab => tab.id === popup.id) && tabs.some(tab => tab.id === top.id && tab.active);
  }, 'The viewer should close the selected popup and restore its opener while a sibling remains open');
  await visibleTab('Auto-close receipt');
  await waitFor(async () => !(await liveTabs()).some(tab => tab.id === automatic.id), 'The application should close its own popup');
  await post('/input', { type: 'click', x: 384, y: 94 });
  await waitFor(() => returnedToStart === 1, 'Actions should return to the opener');
  assert.deepEqual(errors, []);
  const capture = await post('/stop');
  stopRecorder = undefined;
  const opener = capture.actions.find(action => action.page_id === popup.id && action.text === 'Tab opened');
  assert.equal(opener?.opener_page_id, top.id);
  const scroll = capture.actions.find(action => action.type === 'scroll' && action.source === 'page-recorder');
  assert.deepEqual(scroll?.frame_path, ['#profile-frame']);
  assert.match(scroll?.locator, /history/);
  const recordedPointer = capture.actions.filter(action => action.locator?.includes('#pointer'));
  assert.ok(recordedPointer.some(action => action.type === 'dblclick' && action.source === 'page-recorder'),
    JSON.stringify(recordedPointer.map(({ type, source, click_count }) => ({ type, source, click_count }))));
  const actions = host.normalizeCapturedActions(capture.actions);
  const candidates = host.buildRecorderStepCandidates(actions, repositoryModel);
  const source = host.createRecorderAutomationCode(candidates);
  assert.match(source, /frameLocator\("#profile-frame"\)/);
  assert.match(source, /web\.switchTab/);
  assert.match(source, /opener.*current/);
  assert.match(source, /web\.closeTab/);
  assert.match(source, /web\.waitForCurrentTabClosed/);
  assert.match(source, /button: "right"/);
  assert.match(source, /\.dblclick\(/);
  assert.equal(candidates.filter(candidate => candidate.automation_code.includes('target.dblclick()')).length, 1);
  assert.equal(candidates.filter(candidate => candidate.keyword === 'web.closeTab').length, 1);
  playback = createWebRunSession({ engine_run_id: 'recorded-frame-popup', headless: true, browser: 'chromium', web_engine: { active: 'playwright' },
    environment: { base_url: `${origin}/start` }, run_timeout_seconds: 15, max_repair_attempts: 0,
    artifact_policy: { trace_mode: 'off', video_mode: 'off', screenshot_mode: 'off' }, steps: [] });
  await playback.start();
  for (const [index, candidate] of candidates.entries()) {
    const result = await playback.runStep({ id: `scoped-${index}`, order: index + 1, ...candidate });
    assert.equal(result.status, 'passed', result.note);
  }
  await waitFor(() => savedValues.length === 2 && receiptNotes.length === 2 && receiptClicks === 4 && returnedToStart === 2,
    'Replaying should submit the frame and both popups once more');
  assert.deepEqual(savedValues, ['captured contact', 'captured contact']);
  assert.deepEqual(receiptNotes, ['Window note', 'Window note']);
  assert.deepEqual(pointerEvents, ['right', 'double', 'right', 'double']);
  assert.deepEqual(pointerClickCounts, ['1', '2', '1', '2']);
});

test('recorded repeated labels replay inside their named form after generated IDs and layout change', { timeout: 20_000 }, async t => {
  const app = Fastify();
  const form = (name, id, contract = '') => `<form name="${name}" ${contract}><label for="${id}">Email</label><div><input id="${id}"></div></form>`;
  let armed;
  const ready = new Promise(resolve => { armed = resolve; });
  app.post('/ready', async () => { armed(); return { ready: true }; });
  app.get('/', async (_request, reply) => reply.type('text/html').send(`<!doctype html>
    <style>body{margin:0}form{height:70px}input{height:25px;width:160px}</style>
    ${form('shipping', ':r1:')}${form('billing', ':r2:', 'data-testid="billing-contact"')}
    <script>fetch('/ready',{method:'POST'})</script>`));
  app.get('/reordered', async (_request, reply) => reply.type('text/html').send(`<!doctype html>
    ${form('billing', ':r9:')}${form('support', ':r8:')}${form('shipping', ':r7:')}`));
  await registerRecorderRoutes(app);
  const origin = await app.listen({ host: '127.0.0.1', port: 0 });
  t.after(() => app.close());
  const started = await app.inject({ method: 'POST', url: '/api/v1/recorder/sessions', payload: {
    start_url: origin, purpose: 'automation-recording', recorder_mode: 'remote'
  } });
  assert.equal(started.statusCode, 202, started.body);
  const session = started.json();
  const route = `/api/v1/recorder/sessions/${session.id}`;
  const headers = { 'x-hellotest-recorder-token': new URL(session.live_view_path, origin).searchParams.get('token') };
  const post = async (path, payload) => {
    const response = await app.inject({ method: 'POST', url: route + path, headers, payload });
    assert.equal(response.statusCode, 200, response.body);
    return response.json();
  };
  await ready;
  await post('/input', { type: 'click', x: 60, y: 103 });
  await post('/input', { type: 'type', text: 'billing@example.test' });
  const capture = await post('/stop');
  const action = host.normalizeCapturedActions(capture.actions).find(item => ['fill', 'change'].includes(item.type));
  assert.equal(action?.locator, 'locator("[data-testid=\\"billing-contact\\"]").getByRole("textbox", { name: "Email", exact: true })', JSON.stringify(capture.actions));
  assert.deepEqual(Array.from(action.locator_alternatives), [
    'locator("form[name=\\"billing\\"]").getByRole("textbox", { name: "Email", exact: true })',
    'locator("[data-testid=\\"billing-contact\\"]").getByLabel("Email", { exact: true })'
  ]);
  const candidate = host.buildRecorderStepCandidate(action, 1, repositoryModel);
  assert.match(candidate.automation_code, /web\.resolveRecordedTarget/);
  const { automation_code: singleSource } = host.buildRecorderStepCandidate({ ...action, locator_alternatives: [] }, 1, repositoryModel);
  assert.match(singleSource, /const target = page\.locator\(.*\)\.getByRole\("textbox",/);

  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(origin + '/reordered');
  const bindings = createPlaywrightCodeBindings(page, { interpolate: value => value, resolveLocator: value => value, resolveUrl: value => value });
  await replaySource(page, bindings, candidate.automation_code);
  assert.equal(await page.locator('form[name=billing] input').inputValue(), 'billing@example.test');
  assert.equal(await page.locator('form[name=shipping] input').inputValue(), '');
  assert.equal(await page.locator('form[name=support] input').inputValue(), '');
});

test('verified structural captures replay singly and a detached positional target remains blocked for review', { timeout: 20_000 }, async t => {
  const app = Fastify();
  let signalReady;
  const ready = new Promise(resolve => { signalReady = resolve; });
  app.post('/ready', async () => { signalReady(); return { ready: true }; });
  app.get('/', async (_request, reply) => reply.type('text/html').send(`<!doctype html><title>Structural targets</title>
    <style>body{margin:0}button{display:block;height:36px;width:120px}</style>
    <main id="actions"><button onclick="actionLog.push('first')"></button><button onclick="this.remove()"></button></main>
    <script>window.actionLog = []; fetch('/ready', {method:'POST'});</script>`));
  await registerRecorderRoutes(app);
  const origin = await app.listen({ host: '127.0.0.1', port: 0 });
  t.after(() => app.close());
  const started = await app.inject({ method: 'POST', url: '/api/v1/recorder/sessions', payload: {
    start_url: origin, purpose: 'automation-recording', recorder_mode: 'remote'
  } });
  assert.equal(started.statusCode, 202, started.body);
  const session = started.json();
  const route = `/api/v1/recorder/sessions/${session.id}`;
  const headers = { 'x-hellotest-recorder-token': new URL(session.live_view_path, origin).searchParams.get('token') };
  const post = async (path, payload) => {
    const response = await app.inject({ method: 'POST', url: route + path, headers, payload });
    assert.equal(response.statusCode, 200, response.body);
    return response.json();
  };
  await ready;
  await post('/input', { type: 'click', x: 60, y: 15 });
  await post('/input', { type: 'click', x: 60, y: 51 });
  const capture = await post('/stop');
  const liveClicks = capture.actions.filter(action => action.type === 'click' && action.source === 'page-recorder');
  assert.equal(liveClicks.length, 2, JSON.stringify(capture.actions));
  assert.match(liveClicks[0].locator, /nth-child|^xpath=/);
  assert.equal(liveClicks[0].locator_verification, 'playwright');
  assert.equal(liveClicks[0].locator_alternatives, undefined);
  assert.equal(liveClicks[1].locator, null);
  assert.equal(liveClicks[1].locator_verification, undefined);
  assert.equal(liveClicks[1].unverified_target, true);
  assert.throws(() => host.buildRecorderStepCandidates(host.normalizeCapturedActions(capture.actions), repositoryModel), /A recorded element target could not be verified uniquely/);

  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(origin);
  await page.evaluate(recorderInitScript);
  const selected = page.locator('#actions button').first();
  const xpathVariants = await selected.evaluate(element => window.__hellotestRecorderLocatorCandidates(element)
    .filter(candidate => candidate.strategy.includes('XPath')).map(candidate => candidate.locator));
  assert.equal(xpathVariants.length, 2);
  const bindings = createPlaywrightCodeBindings(page, { interpolate: value => value, resolveLocator: value => value, resolveUrl: value => value });
  for (const locator of [liveClicks[0].locator, ...xpathVariants]) {
    const [action] = host.normalizeCapturedActions([{ ...liveClicks[0], locator }]);
    const candidate = host.buildRecorderStepCandidate(action, 1, repositoryModel);
    assert.doesNotMatch(candidate.automation_code, /web\.resolveRecordedTarget/);
    await replaySource(page, bindings, candidate.automation_code);
  }
  assert.deepEqual(await page.evaluate(() => window.actionLog), ['first', 'first', 'first']);
});

test('saved login instructions wait for a late form and enabled submit during background traffic', { timeout: 25000 }, async t => {
  const app = Fastify();
  const submissions = [];
  app.get('/login', async (_request, reply) => reply.type('text/html').send(`<!doctype html>
    <main aria-busy="true"><span>Preparing sign in</span></main><script>
      fetch('/background');
      setTimeout(() => {
        const main = document.querySelector('main');
        main.innerHTML = '<form><label id="email-label" for="email-input">Email <span aria-hidden="true">*</span></label>'
          + '<input id="email-input" type="email" aria-labelledby="email-label" required readonly>'
          + '<label>Password <input id="password-input" type="password" required></label>'
          + '<button id="sign-in" disabled>Sign in</button></form>';
        main.removeAttribute('aria-busy');
        const form = main.querySelector('form'), email = form.querySelector('#email-input');
        const password = form.querySelector('#password-input'), submit = form.querySelector('#sign-in');
        setTimeout(() => { email.readOnly = false; }, 140);
        form.addEventListener('input', () => {
          if (email.value && password.value) setTimeout(() => { submit.disabled = false; }, 200);
        });
        form.addEventListener('submit', async event => {
          event.preventDefault();
          await fetch('/sign-in', { method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ email: email.value, password: password.value }) });
          location.href = '/home';
        });
      }, 450);
    </script>`));
  app.get('/background', async (_request, reply) => { await new Promise(resolve => setTimeout(resolve, 1500)); return reply.send({ ok: true }); });
  app.post('/sign-in', async request => { submissions.push(request.body); return { ok: true }; });
  app.get('/home', async (_request, reply) => reply.type('text/html').send('<h1>Signed in</h1>'));
  const origin = await app.listen({ host: '127.0.0.1', port: 0 });
  const actions = host.normalizeCapturedActions([
    { index: 1, type: 'navigation', source: 'browser', url: `${origin}/login` },
    { index: 2, type: 'fill', source: 'page-recorder', locator: 'input#email-input', value: 'recorded@example.test' },
    { index: 3, type: 'fill', source: 'page-recorder', locator: 'input#password-input', value: '@r.password' },
    { index: 4, type: 'click', source: 'page-recorder', locator: 'button#sign-in', text: 'Sign in' },
    { index: 5, type: 'navigation', source: 'browser', url: `${origin}/home` }
  ]);
  const plan = host.buildRecorderStepCandidates(actions, repositoryModel);
  const source = host.createRecorderAutomationCode(plan);
  assert.match(source, /waitForRecordedReadiness/);
  assert.match(source, /waitForRecordedTarget\(target, "editable"\)/);
  assert.match(source, /waitForRecordedTarget\(target, "visible-enabled"\)/);
  assert.match(source, /page\.waitForURL/);
  const engine = createWebRunSession({ engine_run_id: 'recorded-login-waits', headless: true, browser: 'chromium', web_engine: { active: 'playwright' },
    run_parameters: { 'r.password': 'login-fixture-only' }, run_timeout_seconds: 15, max_repair_attempts: 0,
    timeouts: { domcontentloaded_wait_ms: 100, network_idle_wait_ms: 60, action_timeout_ms: 2500 },
    artifact_policy: { trace_mode: 'off', video_mode: 'off', screenshot_mode: 'off' }, steps: [] });
  t.after(async () => { try { await engine.stop('passed'); } finally { await app.close(); } });
  await engine.start();
  for (const [index, candidate] of plan.entries()) {
    const outcome = await engine.runStep({ id: `login-${index}`, order: index + 1, ...candidate });
    assert.equal(outcome.status, 'passed', outcome.note);
  }
  assert.deepEqual(submissions, [{ email: 'recorded@example.test', password: 'login-fixture-only' }]);
});
