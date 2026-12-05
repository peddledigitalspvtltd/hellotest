import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import { createRequire } from 'node:module';
import { expect } from 'playwright/test';
import { registerAutomationPlaywrightMcp, PLAYWRIGHT_MCP_ENDPOINT } from '../../dist/lib/automationPlaywrightMcp.js';

const require = createRequire(import.meta.url);
const upstream = createRequire(require.resolve('@playwright/mcp/package.json'))('playwright');
const { buildWithUpstreamPlaywright, preActionSelectorError } = require("../../../../services/automation/backend/lib/upstream/automationUpstreamEngineer.js");
const { inspectExecutablePlan } = require('../../../../services/automation/backend/services/automationReadiness.service.js');
const invoke = (app, method, params, session, id = 1) => app.inject({ method: 'POST', url: PLAYWRIGHT_MCP_ENDPOINT,
  headers: session ? { 'mcp-session-id': session } : {}, payload: { jsonrpc: '2.0', id, method, params } });
const text = result => result.content.filter(block => block.type === 'text').map(block => block.text).join('\n');

test('pinned native stale-ref resolution performs no product click; fresh observation permits exactly one popup-opening click', { timeout: 45000 }, async t => {
  const prior = process.env.RECORDER_ALLOWED_PRIVATE_HOSTS;
  process.env.RECORDER_ALLOWED_PRIVATE_HOSTS = [prior, '127.0.0.1'].filter(Boolean).join(',');
  const app = Fastify(); let productRequests = 0;
  app.get('/', (_request, reply) => reply.type('text/html').send('<!doctype html><h1>Products</h1><section><div><a id="product" href="/product" target="_blank">Open product</a></div></section><button onclick="document.querySelector(\'#product\').replaceWith(document.querySelector(\'#product\').cloneNode(true))">Refresh controls</button>'));
  app.get('/product', (_request, reply) => { productRequests++; return reply.type('text/html').send('<h1>Product details</h1>'); });
  await registerAutomationPlaywrightMcp(app, async () => {}, { validateTarget: async () => ({ address: '127.0.0.1', port: 80 }),
    launchBrowser: options => upstream.chromium.launch({ ...options, executablePath: require('playwright').chromium.executablePath() }) });
  const base = await app.listen({ host: '127.0.0.1', port: 0 });
  t.after(async () => { await app.close(); if (prior === undefined) delete process.env.RECORDER_ALLOWED_PRIVATE_HOSTS; else process.env.RECORDER_ALLOWED_PRIVATE_HOSTS = prior; });
  const init = await invoke(app, 'initialize', { protocolVersion: '2025-03-26', clientInfo: { name: 'stale-ref-fixture', version: '1' }, capabilities: {}, _meta: { hellotest: { start_url: base + '/' } } });
  const session = init.headers['mcp-session-id']; assert.ok(session);
  const call = async (name, args = {}) => (await invoke(app, 'tools/call', { name, arguments: args }, session)).json().result;
  await invoke(app, 'notifications/initialized', {}, session, null);
  assert.notEqual((await call('browser_navigate', { url: base + '/' })).isError, true);
  const found = text(await call('browser_find', { text: 'Open product' }));
  const oldRef = found.match(/link "Open product" \[ref=([^\]]+)\]/)?.[1]; assert.ok(oldRef, found);
  // A depth-limited render does not itself change native DOM identities.
  await call('browser_snapshot', { depth: 1 });
  assert.notEqual((await call('browser_generate_locator', { target: oldRef })).isError, true);
  const refreshed = text(await call('browser_snapshot'));
  const refreshRef = refreshed.match(/button "Refresh controls" \[ref=([^\]]+)\]/)?.[1]; assert.ok(refreshRef, refreshed);
  await call('browser_snapshot', { target: refreshRef });
  const outsideScope = await call('browser_generate_locator', { target: oldRef });
  assert.equal(outsideScope.isError, true, 'A targeted native snapshot replaces the queried frame ref inventory outside its subtree');
  assert.match(text(outsideScope), /not found in the current page snapshot/);
  assert.equal(productRequests, 0);
  await call('browser_find', { text: 'Open product' });
  assert.notEqual((await call('browser_generate_locator', { target: oldRef })).isError, true, 'A fresh full-page find restores the still-connected element reference');
  assert.notEqual((await call('browser_click', { target: refreshRef })).isError, true);
  const stale = await call('browser_click', { target: oldRef });
  assert.equal(stale.isError, true);
  assert.match(text(stale), new RegExp(`(?:^|\\n)### Error\\s*\\nError: Ref ${oldRef} not found in the current page snapshot\\. Try capturing new snapshot\\.`));
  assert.doesNotMatch(text(stale), /### Ran Playwright code/);
  assert.equal(preActionSelectorError('browser_click', stale), true, 'The host recognizes only the proven pre-action native error');
  assert.equal(productRequests, 0, 'The stale reference failed before a click or product request');
  const fresh = text(await call('browser_find', { text: 'Open product' }));
  const newRef = fresh.match(/link "Open product" \[ref=([^\]]+)\]/)?.[1]; assert.ok(newRef, fresh); assert.notEqual(newRef, oldRef);
  const clicked = await call('browser_click', { target: newRef });
  assert.notEqual(clicked.isError, true, text(clicked));
  const deadline = Date.now() + 5000;
  while (productRequests === 0 && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(productRequests, 1, 'Only the fresh native click opens the product popup');
});

test('the shared Web build reviews an actual native tab before continuing to the exact authored action', { timeout: 45000 }, async t => {
  const previousHosts = process.env.RECORDER_ALLOWED_PRIVATE_HOSTS;
  process.env.RECORDER_ALLOWED_PRIVATE_HOSTS = [previousHosts, '127.0.0.1'].filter(Boolean).join(',');
  const app = Fastify();
  let saves = 0;
  app.get('/', (_request, reply) => reply.type('text/html').send(`<!doctype html><title>Account preferences</title>
    <main><div role="tablist" aria-label="Preferences"><button role="tab" aria-selected="true">General</button><button role="tab" id="billing" aria-selected="false">Billing</button></div>
    <section hidden id="panel"><button id="save">Save</button><div role="status"></div></section></main>
    <script>billing.onclick=()=>{billing.setAttribute('aria-selected','true');panel.hidden=false;};
    save.onclick=async()=>{await fetch('/saved',{method:'POST'});document.querySelector('[role=status]').textContent='Preferences saved';};</script>`));
  app.post('/saved', async () => { saves++; return { ok: true }; });
  await registerAutomationPlaywrightMcp(app, async () => {}, { validateTarget: async () => ({ address: '127.0.0.1', port: 80 }),
    launchBrowser: options => upstream.chromium.launch({ ...options, executablePath: require('playwright').chromium.executablePath() }) });
  const startUrl = (await app.listen({ host: '127.0.0.1', port: 0 })) + '/';
  t.after(async () => {
    await app.close();
    if (previousHosts === undefined) delete process.env.RECORDER_ALLOWED_PRIVATE_HOSTS;
    else process.env.RECORDER_ALLOWED_PRIVATE_HOSTS = previousHosts;
  });
  const init = await invoke(app, 'initialize', { protocolVersion: '2025-03-26', clientInfo: { name: 'authoring-fixture', version: '1' }, capabilities: {}, _meta: { hellotest: { start_url: startUrl } } });
  const session = init.headers['mcp-session-id'];
  assert.ok(session);
  await invoke(app, 'notifications/initialized', {}, session, null);
  const { tools } = (await invoke(app, 'tools/list', {}, session)).json().result;
  const calls = [];
  let actorTurns = 0;
  const result = await buildWithUpstreamPlaywright({
    steps: [{ id: 'preferences', step_order: 1, action: 'Click the "Save" button', expected_result: 'Preferences saved is visible' }],
    startUrl, interactive: true, validate: inspectExecutablePlan,
    browser: { tools, close: async () => {}, call: async (name, args) => {
      calls.push(name);
      return (await invoke(app, 'tools/call', { name, arguments: args }, session)).json().result;
    } },
    complete: async request => {
      if (request.phase === 'upstream_prerequisite_review') return { decision: 'allow', necessary_for_current_goal: true, changes_test_intent: false };
      if (request.phase === 'upstream_browser_actor') {
        const packet = JSON.parse(request.prompt);
        actorTurns++;
        if (actorTurns === 1) {
          const target = packet.prerequisite_review.targets.find(item => item.name === 'Billing');
          assert.ok(target);
          return { prerequisite_request: { target_ref: target.ref, evidence_id: packet.prerequisite_review.evidence_id, reason: 'Reveal the Billing preferences save control.' } };
        }
        if (actorTurns === 2) {
          const target = packet.next_action_candidates.ranked.find(item => item.name === 'Save');
          assert.ok(target);
          return { tool: { name: 'browser_click', arguments: { target: target.ref } } };
        }
        return { done: true };
      }
      if (request.phase === 'upstream_source') {
        const { native_emitted_code } = JSON.parse(request.prompt);
        return { automation_code: native_emitted_code + '\nawait expect(page.getByRole("status")).toHaveText("Preferences saved");' };
      }
      return {};
    }
  });
  assert.deepEqual(calls, ['browser_navigate', 'browser_snapshot', 'browser_click', 'browser_snapshot', 'browser_click', 'browser_snapshot']);
  assert.equal(saves, 1);
  assert.equal(result.browser_evidence.sections[0].prerequisite_receipts.length, 1);
  assert.match(result.updates[0].automation_code, /Billing[\s\S]*Save[\s\S]*toHaveText\("Preferences saved"\)/);
});

test('the shared Web build uses native find and locator generation in the same browser to retain the exact scoped click', { timeout: 45000 }, async t => {
  const previousHosts = process.env.RECORDER_ALLOWED_PRIVATE_HOSTS;
  process.env.RECORDER_ALLOWED_PRIVATE_HOSTS = [previousHosts, '127.0.0.1'].filter(Boolean).join(',');
  const app = Fastify();
  const approvals = [];
  app.get('/', (_request, reply) => reply.type('text/html').send(`<!doctype html><title>Review queue</title>
    <table aria-label="Reviews"><tbody>
      <tr aria-label="Archive"><td><button data-testid="approve-archive" onclick="approve('archive')">Approve</button></td></tr>
      <tr aria-label="Pending"><td><button data-testid="approve-pending" onclick="approve('pending')">Approve</button></td></tr>
    </tbody></table><div role="status"></div>
    <script>async function approve(row) { await fetch('/approve/' + row, {method:'POST'}); document.querySelector('[role=status]').textContent = 'Pending approved'; }</script>`));
  app.post('/approve/:row', async request => { approvals.push(request.params.row); return { ok: true }; });
  await registerAutomationPlaywrightMcp(app, async () => {}, { validateTarget: async () => ({ address: '127.0.0.1', port: 80 }),
    launchBrowser: options => upstream.chromium.launch({ ...options, executablePath: require('playwright').chromium.executablePath() }) });
  const startUrl = (await app.listen({ host: '127.0.0.1', port: 0 })) + '/';
  t.after(async () => {
    await app.close();
    if (previousHosts === undefined) delete process.env.RECORDER_ALLOWED_PRIVATE_HOSTS;
    else process.env.RECORDER_ALLOWED_PRIVATE_HOSTS = previousHosts;
  });
  const init = await invoke(app, 'initialize', { protocolVersion: '2025-03-26', clientInfo: { name: 'native-find-fixture', version: '1' }, capabilities: {}, _meta: { hellotest: { start_url: startUrl } } });
  const session = init.headers['mcp-session-id'];
  assert.ok(session);
  await invoke(app, 'notifications/initialized', {}, session, null);
  const { tools } = (await invoke(app, 'tools/list', {}, session)).json().result;
  const calls = [];
  let actorTurns = 0, pendingRef;
  const result = await buildWithUpstreamPlaywright({
    steps: [{ id: 'review', step_order: 1, action: 'Click the "Approve" button in the "Pending" row', expected_result: 'Pending approved is visible' }],
    startUrl, interactive: true, validate: inspectExecutablePlan,
    browser: { tools, close: async () => {}, call: async (name, args) => {
      calls.push({ name, args });
      return (await invoke(app, 'tools/call', { name, arguments: args }, session)).json().result;
    } },
    complete: async request => {
      if (request.phase === 'upstream_browser_actor') {
        const packet = JSON.parse(request.prompt);
        const latestText = text(packet.latest_observation.result);
        actorTurns++;
        if (actorTurns === 1) return { tool: { name: 'browser_find', arguments: { text: 'Approve' } } };
        if (actorTurns === 2) {
          assert.equal(packet.target_observation?.scope, 'targeted_results', latestText);
          assert.equal(packet.target_observation.evidence_id, packet.latest_observation.evidence_id);
          assert.match(latestText, /### Result\r?\nFound 2 matches/);
          pendingRef = packet.next_action_candidates.ranked.find(item => item.name === 'Approve')?.ref;
          assert.ok(pendingRef, latestText);
          const decoy = [...latestText.matchAll(/button "Approve" \[ref=([^\]]+)\]/g)].find(match => match[1] !== pendingRef)?.[1];
          assert.ok(decoy, latestText);
          return { tool: { name: 'browser_click', arguments: { target: decoy } } };
        }
        if (actorTurns === 3) {
          assert.equal(packet.host_feedback.code, 'AUTOMATION_UPSTREAM_AUTHORED_ACTION_TARGET_MISMATCH');
          return { tool: { name: 'browser_generate_locator', arguments: { target: pendingRef } } };
        }
        if (actorTurns === 4) {
          assert.match(latestText, /approve-pending/);
          assert.equal(packet.next_action_candidates.ranked[0].ref, pendingRef);
          return { tool: { name: 'browser_click', arguments: { target: pendingRef } } };
        }
        if (actorTurns === 5) {
          assert.deepEqual(packet.current_section_actions, { confirmed: 1, remaining: [] });
          return { tool: { name: 'browser_verify_text_visible', arguments: { text: 'Pending approved' } } };
        }
        return { done: true };
      }
      if (request.phase === 'upstream_source') {
        const packet = JSON.parse(request.prompt);
        assert.equal(packet.confirmed_authored_actions, 1);
        assert.match(packet.native_emitted_code, /approve-pending/);
        return { automation_code: packet.native_emitted_code };
      }
      return {};
    }
  });
  assert.deepEqual(calls.filter(call => call.name === 'browser_click').map(call => call.args.target), [pendingRef]);
  assert.deepEqual(approvals, ['pending']);
  assert.equal(result.side_effects.browser_actions, 1);
  assert.equal(result.browser_evidence.sections[0].expected_result_evidence, 'native_check_observed');
  assert.match(result.updates[0].automation_code, /approve-pending[\s\S]*Pending approved/);
});

test('a real MCP text write reveals a dependent field before the builder admits another write', { timeout: 45000 }, async t => {
  const previousHosts = process.env.RECORDER_ALLOWED_PRIVATE_HOSTS;
  process.env.RECORDER_ALLOWED_PRIVATE_HOSTS = [previousHosts, '127.0.0.1'].filter(Boolean).join(',');
  const app = Fastify();
  app.get('/', (_request, reply) => reply.type('text/html').send(`<!doctype html><title>Address</title>
    <label>Country <input id="country"></label><label>Postal code <input id="postal"></label>
    <div role="status"></div>
    <script>
      document.querySelector('#country').addEventListener('input', () => {
        const postal = document.querySelector('#postal');
        postal.closest('label').insertAdjacentHTML('beforebegin', '<label>Region <input></label>');
        const replacement = postal.cloneNode();
        postal.replaceWith(replacement);
        replacement.addEventListener('input', () => {
          document.querySelector('[role=status]').textContent = 'Address details ready';
        });
      }, {once:true});
    </script>`));
  await registerAutomationPlaywrightMcp(app, async () => {}, { validateTarget: async () => ({ address: '127.0.0.1', port: 80 }),
    launchBrowser: options => upstream.chromium.launch({ ...options, executablePath: require('playwright').chromium.executablePath() }) });
  const startUrl = (await app.listen({ host: '127.0.0.1', port: 0 })) + '/';
  t.after(async () => {
    await app.close();
    if (previousHosts === undefined) delete process.env.RECORDER_ALLOWED_PRIVATE_HOSTS;
    else process.env.RECORDER_ALLOWED_PRIVATE_HOSTS = previousHosts;
  });
  const init = await invoke(app, 'initialize', { protocolVersion: '2025-03-26', clientInfo: { name: 'dependent-form-fixture', version: '1' },
    capabilities: {}, _meta: { hellotest: { start_url: startUrl } } });
  const session = init.headers['mcp-session-id'];
  assert.ok(session);
  await invoke(app, 'notifications/initialized', {}, session, null);
  const { tools } = (await invoke(app, 'tools/list', {}, session)).json().result;
  const calls = [];
  const edit = (target, value) => ({ name: 'browser_type', arguments: { target, text: value } });
  let actorTurns = 0, countryRef, originalPostal, currentPostal;
  const result = await buildWithUpstreamPlaywright({
    startUrl, interactive: true, validate: inspectExecutablePlan,
    steps: [{ id: 'address', step_order: 1, action: 'Enter the country and postal code.', expected_result: 'Address details ready is visible.' }],
    browser: { tools, close: async () => {}, call: async (name, args) => {
      calls.push({ name, args });
      return (await invoke(app, 'tools/call', { name, arguments: args }, session)).json().result;
    } },
    complete: async request => {
      if (request.phase === 'upstream_browser_actor') {
        const packet = JSON.parse(request.prompt);
        const latest = text(packet.latest_observation.result);
        switch (++actorTurns) {
          case 1: {
            countryRef = /textbox "Country" \[ref=([^\]]+)\]/.exec(latest)?.[1];
            originalPostal = /textbox "Postal code" \[ref=([^\]]+)\]/.exec(latest)?.[1];
            assert.ok(countryRef && originalPostal);
            return { tool: { name: 'browser_fill_form', arguments: { fields: [
              { target: countryRef, type: 'textbox', name: 'Country', value: 'Canada' },
              { target: originalPostal, type: 'textbox', name: 'Postal code', value: 'K1A 0B1' }
            ] } } };
          }
          case 2:
            assert.equal(packet.host_feedback.code, 'AUTOMATION_UPSTREAM_REPLAN_AFTER_FORM_CHANGE');
            assert.ok(packet.form_control_changes.added.some(field => field.name === 'Region'));
            currentPostal = packet.form_control_changes.added.find(field => field.name === 'Postal code')?.ref;
            assert.ok(currentPostal);
            assert.notEqual(currentPostal, originalPostal);
            return { tool: edit(currentPostal, 'K1A 0B1') };
          case 3:
            return { tool: { name: 'browser_verify_text_visible', arguments: { text: 'Address details ready' } } };
          default:
            return { done: true };
        }
      }
      if (request.phase === 'upstream_source') return { automation_code: JSON.parse(request.prompt).native_emitted_code };
      return {};
    }
  });
  assert.deepEqual(calls.filter(call => call.name === 'browser_fill_form').map(call => call.args.fields.map(field => field.target)), [[countryRef]]);
  assert.deepEqual(calls.filter(call => call.name === 'browser_type').map(call => call.args.target), [currentPostal]);
  assert.equal(result.side_effects.browser_actions, 2);
  assert.match(result.updates[0].automation_code, /Canada[\s\S]*K1A 0B1[\s\S]*Address details ready/);
});

test('the real MCP sign-in form binds the configured username to the Email input', { timeout: 45000 }, async t => {
  const prior = process.env.RECORDER_ALLOWED_PRIVATE_HOSTS;
  process.env.RECORDER_ALLOWED_PRIVATE_HOSTS = [prior, '127.0.0.1'].filter(Boolean).join(',');
  const app = Fastify();
  app.get('/', (_request, reply) => reply.type('text/html').send(`<!doctype html><title>Sign in</title>
    <main><form>
      <label>Email <span aria-hidden="true">*</span><input type="email" autocomplete="email" autofocus required></label>
      <label>Password <span aria-hidden="true">*</span><input type="password" autocomplete="current-password" required></label>
      <button>Sign in to HelloTest</button>
    </form></main>`));
  await registerAutomationPlaywrightMcp(app, async () => {}, { validateTarget: async () => ({ address: '127.0.0.1', port: 80 }),
    launchBrowser: options => upstream.chromium.launch({ ...options, executablePath: require('playwright').chromium.executablePath() }) });
  const startUrl = (await app.listen({ host: '127.0.0.1', port: 0 })) + '/';
  t.after(async () => {
    await app.close();
    if (prior === undefined) delete process.env.RECORDER_ALLOWED_PRIVATE_HOSTS;
    else process.env.RECORDER_ALLOWED_PRIVATE_HOSTS = prior;
  });
  const init = await invoke(app, 'initialize', { protocolVersion: '2025-03-26', clientInfo: { name: 'sign-in-identity-fixture', version: '1' },
    capabilities: {}, _meta: { hellotest: { start_url: startUrl } } });
  const session = init.headers['mcp-session-id'];
  assert.ok(session);
  await invoke(app, 'notifications/initialized', {}, session, null);
  const { tools } = (await invoke(app, 'tools/list', {}, session)).json().result;
  const typed = [];
  let turns = 0;
  const result = await buildWithUpstreamPlaywright({
    startUrl, interactive: true, validate: inspectExecutablePlan,
    steps: [{ id: 'credentials', step_order: 1, action: 'Enter credentials on the sign-in form: Username=@r.username and Password=@r.password',
      expected_result: 'The Username field shows @r.username and the Password field is populated', parameter_references: ['r.username', 'r.password'] }],
    parameterBindings: { parameterValues: { 'r.username': 'qa@example.test', 'r.password': 'Fictional login fixture' } },
    browser: { tools, close: async () => {}, call: async (name, args) => {
      if (name === 'browser_type') typed.push(args.target);
      return (await invoke(app, 'tools/call', { name, arguments: args }, session)).json().result;
    } },
    complete: async request => {
      const packet = JSON.parse(request.prompt);
      if (request.phase === 'upstream_browser_actor') {
        if (++turns > 1) return { done: true };
        const { identity, password } = packet.sign_in_form_evidence.controls;
        assert.equal(identity.name, 'Email');
        assert.equal(password.name, 'Password');
        return { tool_calls: [
          { name: 'browser_type', arguments: { target: identity.ref, text: '@r.username' } },
          { name: 'browser_type', arguments: { target: password.ref, text: '@r.password' } }
        ] };
      }
      assert.equal(request.phase, 'upstream_source');
      return { automation_code: [packet.native_emitted_code,
        'await expect(page.getByRole("textbox",{name:"Email",exact:true})).toHaveValue(params["r.username"]);',
        'await expect(page.getByRole("textbox",{name:"Password",exact:true})).not.toHaveValue("");'].join('\n') };
    }
  });
  assert.equal(typed.length, 2);
  assert.equal(new Set(typed).size, 2);
  assert.equal(result.browser_evidence.live_validation.status, 'observed');
  assert.match(result.updates[0].automation_code, /Email[\s\S]*\.fill\(params\["r.username"\]\)/);
  const replayBrowser = await upstream.chromium.launch({ executablePath: require('playwright').chromium.executablePath() });
  t.after(() => replayBrowser.close());
  const page = await replayBrowser.newPage();
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  const replay = new AsyncFunction('page', 'expect', 'params', result.updates[0].automation_code);
  await replay(page, expect, { 'r.username': 'replay@example.test', 'r.password': 'Second fictional fixture' });
  await expect(page.getByRole('textbox', { name: 'Email', exact: true })).toHaveValue('replay@example.test');
});
