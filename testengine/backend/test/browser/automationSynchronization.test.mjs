import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('plain JS, function helpers and instructions share configured waits and truthful assertions', {timeout:45000}, async t => {
  const root = await mkdtemp(join(tmpdir(), 'hellotest-synchronization-'));
  process.env.ARTIFACT_ROOT = root;
  const { createWebRunSession } = await import('../../dist/lib/webEngine.js');
  const app = Fastify();let sideEffects=0;
  app.get('/side-effect',async()=>{sideEffects++;return{changed:true};});
  app.get('/', async (_req, reply) => reply.type('text/html').send(`<!doctype html><h1>Ready</h1><label>Ready<input id="ready" type="checkbox" checked></label>
    <button id="submit" onclick="setTimeout(()=>document.querySelector('output').textContent='Completed',180)">Submit</button>
    <button id="disabled" disabled>Later</button><output>Waiting</output>`));
  app.get('/background', async (_req, reply) => reply.type('text/html').send('<!doctype html><h1>App shell</h1><script>fetch("/background-data").catch(()=>{});</script>'));
  app.get('/background-data', async (_req, reply) => { await new Promise(resolve => setTimeout(resolve, 350)); return reply.send({ ready: true }); });
  app.get('/slow', async (_req, reply) => { await new Promise(resolve => setTimeout(resolve, 2400)); return reply.type('text/html').send('<h1>Slow page</h1>'); });
  const base = await app.listen({ host:'127.0.0.1', port:0 });
  const session = createWebRunSession({ engine_run_id:'synchronization', browser:'chromium', headless:true, web_engine:{active:'playwright'}, environment:{base_url:base},
    run_timeout_seconds:20, max_repair_attempts:0, timeouts:{action_timeout_ms:1500,assertion_timeout_ms:3000,navigation_timeout_ms:1500,domcontentloaded_wait_ms:500,network_idle_wait_ms:50},
    artifact_policy:{trace_mode:'off',video_mode:'off',screenshot_on_failure:false,screenshot_on_success:false,capture_console:false,capture_network:false}, steps:[] });
  t.after(async()=>{await session.stop('failed');await app.close();await rm(root,{recursive:true,force:true});});
  await session.start();
  let index=0;
  const run = input => session.runStep({id:`step-${++index}`,order:index,step_type:'web',action:'Fixture section',expected_result:null,...input});
  const helper = await run({ automation_code:'function label() { return "Completed"; }\nawait test.step("submit", async()=>{ await page.locator("#submit").click(); await web.expectText("output",label()); });' });
  assert.equal(helper.status,'passed',helper.note);
  assert.ok(helper.line_results.some(row=>row.status==='passed'));
  assert.ok(helper.web_detail.readiness_waits.length, 'startup readiness probes appear once in the first step trace');
  const pointer = helper.web_detail.readiness_waits.find(wait => wait.state === 'actionability');
  assert.deepEqual(pointer?.checks, ['attached', 'visible', 'stable', 'receives_events', 'enabled']);
  assert.equal(pointer?.line, 2);
  const waitForState = await run({automation_code:'await page.evaluate(()=>setTimeout(()=>document.querySelector("#disabled").disabled=false,180));\nawait web.expectEnabled("#disabled");\nawait web.expectHidden("#never-present");'});
  assert.equal(waitForState.status,'passed',waitForState.note);
  assert.deepEqual(waitForState.web_detail.readiness_waits, [], 'a prior readiness probe is not duplicated into later step traces');
  for (const action of ['Check #ready','Check #ready','Uncheck #ready','Uncheck #ready']) {
    const result=await run({action});assert.equal(result.status,'passed',result.note);
  }
  assert.equal((await run({automation_code:'await expect(page.locator("#ready")).not.toBeChecked();'})).status,'passed');
  const started=Date.now();
  const missing=await run({automation_code:'await page.locator("#does-not-exist").click();'});
  assert.equal(missing.status,'failed');assert.match(missing.note,/1500ms/);assert.ok(Date.now()-started<4500,'Native actions use the configured default timeout.');
  assert.ok(missing.web_detail.readiness_waits.some(wait => wait.state === 'actionability' && wait.status === 'timed_out' && wait.line === 1));
  const unsupported=await run({action:'Click #submit',expected_result:'The system satisfies all enterprise security criteria'});
  assert.equal(unsupported.status,'failed');assert.match(unsupported.note,/explicit assertion/);
  for(const source of [
    `page.goto("${base}/side-effect");`,
    'expect(page.locator("h1")).toHaveText("Ready");',
    `Promise.all([page.goto("${base}/side-effect")]);`,
    'const button=page.locator("#submit");button.click();',
    `const pending=page.goto("${base}/side-effect");`
  ]) {
    const detached=await run({automation_code:source});
    assert.equal(detached.status,'failed');assert.match(detached.note,/browser operation promise|retained browser promise/);
  }
  assert.equal(sideEffects,0,'Detached source is rejected before browser side effects begin.');
  for(const source of [
    'const pending=page.locator("#submit").click();await pending;',
    'const pending=page.locator("#submit").click();await Promise.all([pending]);',
    'const pending=page.locator("#submit").click();const joined=Promise.all([pending]);await joined;',
    'const pending=page.locator("#submit").click();return pending;'
  ]) {
    const owned=await run({automation_code:source});assert.equal(owned.status,'passed',owned.note);
  }
  const slow=await run({automation_code:'await page.goto("/slow");'});
  assert.equal(slow.status,'failed');assert.match(slow.note,/1500ms/);
  const background=await run({automation_code:'await page.goto("/background"); await expect(page.locator("h1")).toHaveText("App shell");'});
  assert.equal(background.status,'passed',background.note);
  assert.ok(background.web_detail.readiness_waits.some(wait=>wait.state==='commit'&&wait.status==='ready'));
  assert.ok(background.web_detail.readiness_waits.some(wait=>wait.state==='application_requests'&&wait.status==='timed_out'), 'a bounded application request probe timeout is diagnostic and does not fail a ready app assertion');
  const wrapped=await run({automation_code:'import {test,expect} from "@playwright/test";\ntest("one flow",async({page})=>{\n await page.goto("/");\n await test.step("verify",async()=>{await expect(page.locator("#ready")).toBeChecked();});\n});'});
  assert.equal(wrapped.status,'passed',wrapped.note);
  for (const wrapper of [
    '// @hellotest-options screenshotOnFailure\nexport default async function ({ page,expect }) { await expect(page.locator("h1")).toHaveText("Ready"); capture("t.wrapper","default"); }',
    '// @hellotest-options optional\nasync ({ page,expect }) => { await expect(page.locator("h1")).toHaveText("Ready"); capture("t.wrapper","arrow"); }'
  ]) {
    const result=await run({automation_code:wrapper});
    assert.equal(result.status,'passed',result.note);assert.ok(result.captures['t.wrapper'],'A metadata comment must not leave a wrapper uninvoked.');
  }
});

test('legacy recorded textbox actions recover a verified decorative required marker without widening the match', { timeout: 20000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'hellotest-recorded-field-'));
  process.env.ARTIFACT_ROOT = root;
  const { createWebRunSession } = await import('../../dist/lib/webEngine.js');
  const app = Fastify();
  app.get('/', async (_request, reply) => reply.type('text/html').send(`<!doctype html>
    <label id="email-label" for="email-input"><span>Email</span><span aria-hidden="true"> *</span></label>
    <input type="email" id="email-input" aria-labelledby="email-label" aria-required="true">`));
  const base = await app.listen({ host: '127.0.0.1', port: 0 });
  const session = createWebRunSession({
    engine_run_id: 'legacy-required-marker', browser: 'chromium', headless: true, web_engine: { active: 'playwright' },
    environment: { base_url: base }, run_timeout_seconds: 15, max_repair_attempts: 0,
    timeouts: { action_timeout_ms: 1500, assertion_timeout_ms: 1500 },
    object_repository: [{ id: 'email', page_key: 'Login', object_name: 'GetByRole Textbox Name Email', locator_intent: 'Email',
      locator: 'getByRole("textbox", { name: "Email *", exact: true })', previous_locators: ['input#email-input'] }],
    artifact_policy: { trace_mode: 'off', video_mode: 'off', screenshot_on_failure: false, capture_console: false, capture_network: false },
    steps: []
  });
  t.after(async () => { await session.stop('failed'); await app.close(); await rm(root, { recursive: true, force: true }); });
  await session.start();
  let index = 0;
  const run = automation_code => session.runStep({ id: 'required-' + ++index, order: index, step_type: 'web',
    action: 'Fixture section', expected_result: null, automation_code });
  const exactLocator = 'page.getByRole("textbox", { name: "Email *", exact: true })';
  const click = '// Keyword: web.click("recorded field")\n{\n  const target = ' + exactLocator + ';\n  await target.click();\n}';
  const fill = '// Keyword: web.fill("recorded field", "fixture")\n{\n  const target = ' + exactLocator + ';\n  await target.fill("case@example.test");\n}';
  const clicked = await run(click);
  assert.equal(clicked.status, 'passed', clicked.note);
  const filled = await run(fill);
  assert.equal(filled.status, 'passed', filled.note);
  assert.equal((await run('await expect(page.locator("#email-input")).toHaveValue("case@example.test");')).status, 'passed');
  await run('await page.evaluate(() => { const email = document.querySelector("#email-input"); email.remove(); setTimeout(() => document.body.append(email), 850); });');
  const legacyAlias = fill.replace(exactLocator, 'page.locator("Login.GetByRole Textbox Name Email")');
  const repaired = await run(legacyAlias);
  assert.equal(repaired.status, 'passed', repaired.note);
  const fresh = await run('// Keyword: web.fill("input#email-input", "fresh@example.test")\n{\nconst target = page.locator("input#email-input");\nawait web.waitForRecordedTarget(target, "editable");\nawait target.fill("fresh@example.test");\n}');
  assert.equal(fresh.status, 'passed', fresh.note);
  assert.deepEqual(fresh.line_results.map(({line, kind}) => [line, kind]), [[4, 'technical'], [5, undefined]]);
  assert.deepEqual(fresh.web_detail.readiness_waits.filter(wait => wait.line === 4)
    .map(({state, status, attempt}) => [state, status, attempt]),
    [['element_attached', 'ready', 1], ['element_visible', 'ready', 1], ['element_editable', 'ready', 1]]);
  assert.deepEqual(fresh.web_detail.readiness_waits.find(wait => wait.line === 5 && wait.state === 'actionability')?.checks,
    ['attached', 'visible', 'enabled', 'editable']);
  assert.equal((await run('await expect(page.locator("#email-input")).toHaveValue("fresh@example.test");')).status, 'passed');
  assert.equal((await run(click.split('\n').slice(1).join('\n'))).status, 'failed', 'Authored exact selectors stay exact');
  await run('await page.evaluate(() => document.body.insertAdjacentHTML("beforeend", \'<label>Email<input id="second"></label>\'));');
  assert.equal((await run(fill)).status, 'failed', 'Two possible targets cannot authorize a replacement');
  assert.equal((await run('await expect(page.locator("#second")).toHaveValue("");')).status, 'passed');
});

test('recorded locator resolution recovers changed markup, narrows repeated controls and refuses conflicts', { timeout: 20000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'hellotest-recorded-candidates-'));
  process.env.ARTIFACT_ROOT = root;
  const { createWebRunSession } = await import('../../dist/lib/webEngine.js');
  const app = Fastify();
  app.get('/', async (_request, reply) => reply.type('text/html').send(`<!doctype html>
    <output id="result" data-actual="0" data-decoy="0"></output>
    <button id="current-save" data-testid="save-action" onclick="result.dataset.actual++">Save</button>
    <button id="separate-action" onclick="result.dataset.decoy++">Continue</button>
    <iframe id="pane" src="/inner"></iframe>`));
  app.get('/inner', async (_request, reply) => reply.type('text/html').send(`<!doctype html>
    <button id="inner-save" data-testid="save-action" onclick="this.textContent='Saved in frame'">Save</button>`));
  const base = await app.listen({ host: '127.0.0.1', port: 0 });
  const session = createWebRunSession({
    engine_run_id: 'recorded-candidate-resolution', browser: 'chromium', headless: true, web_engine: { active: 'playwright' },
    environment: { base_url: base }, run_timeout_seconds: 15, max_repair_attempts: 0,
    timeouts: { action_timeout_ms: 800, assertion_timeout_ms: 1000, network_idle_wait_ms: 100 },
    artifact_policy: { trace_mode: 'off', video_mode: 'off', screenshot_on_failure: false }, steps: []
  });
  t.after(async () => { await session.stop('failed'); await app.close(); await rm(root, { recursive: true, force: true }); });
  await session.start();
  let order = 0;
  const run = automation_code => session.runStep({ id: `selector-${++order}`, order, step_type: 'web', action: 'Fixture action', automation_code });
  const click = (id, scope = 'page') => `// Keyword: web.click("Save")
    const target = await web.resolveRecordedTarget([${scope}.locator(${JSON.stringify(id)}), ${scope}.getByTestId('save-action'), ${scope}.getByRole('button', {name:'Save',exact:true})]);
    await web.waitForRecordedTarget(target, 'visible-enabled');
    await target.click();`;

  const renamed = await run(click('#original-save'));
  assert.equal(renamed.status, 'passed', renamed.note);
  assert.ok(renamed.web_detail.readiness_waits.some(wait => wait.state === 'locator_resolved' && wait.status === 'ready'));
  assert.ok(renamed.web_detail.readiness_waits.some(wait => wait.state === 'element_enabled' && wait.status === 'ready'));
  await run(`await page.locator('#separate-action').evaluate(button => { button.textContent = 'Save'; });`);
  const repeated = await run(click('#current-save'));
  assert.equal(repeated.status, 'passed', repeated.note);

  await run(`await page.locator('#separate-action').evaluate(button => { button.id = 'original-save'; button.textContent = 'Continue'; });`);
  const conflict = await run(click('#original-save'));
  assert.equal(conflict.status, 'failed');
  assert.match(conflict.note, /recorded locator candidates matched different elements/i);
  const transientConflict = await run(`
    const decoy = page.locator('#original-save');
    await decoy.evaluate(button => { setTimeout(() => button.remove(), 350); });
    const target = await web.resolveRecordedTarget([decoy, page.getByTestId('save-action')]);
    await target.click();`);
  assert.equal(transientConflict.status, 'failed');
  assert.match(transientConflict.note, /recorded locator candidates matched different elements/i);
  const unchanged = await run(`await expect(page.locator('#result')).toHaveAttribute('data-actual', '2'); await expect(page.locator('#result')).toHaveAttribute('data-decoy', '0');`);
  assert.equal(unchanged.status, 'passed', unchanged.note);

  const crossed = await run(`await web.resolveRecordedTarget([page.locator('#current-save'), page.frameLocator('#pane').getByTestId('save-action')]);`);
  assert.equal(crossed.status, 'failed');
  assert.match(crossed.note, /same document/);
  const frame = await run(click('#inner-save', `page.frameLocator('#pane')`));
  assert.equal(frame.status, 'passed', frame.note);
  assert.ok(frame.web_detail.readiness_waits.some(wait => wait.state === 'actionability' && wait.scope === 'iframe'));
  const submittedInFrame = await run(`await expect(page.frameLocator('#pane').locator('#inner-save')).toHaveText('Saved in frame');`);
  assert.equal(submittedInFrame.status, 'passed', submittedInFrame.note);
  const authoredNetwork = await run('await page.waitForLoadState("networkidle");');
  assert.equal(authoredNetwork.status, 'passed', authoredNetwork.note);
  assert.equal(authoredNetwork.line_results[0]?.kind, undefined);
  const disabled = await run([
    'const target = page.locator("#current-save");',
    'await target.evaluate(element => { element.disabled = true; });',
    'await web.waitForRecordedTarget(target, "visible-enabled");',
    'await target.click();'
  ].join('\n'));
  assert.equal(disabled.status, 'failed');
  assert.equal(disabled.line_results.find(row => row.line === 3)?.kind, 'technical');
  assert.ok(disabled.web_detail.readiness_waits.some(wait => wait.line === 3 && wait.state === 'element_enabled' && wait.status === 'timed_out'));
  assert.ok(!disabled.line_results.some(row => row.line === 4), 'a timed-out readiness condition prevents dispatch');
});

test('SPA action readiness tracks fresh requests and treats probe timeouts as advisory', { timeout: 20000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'hellotest-spa-readiness-'));
  process.env.ARTIFACT_ROOT = root;
  const { createWebRunSession } = await import('../../dist/lib/webEngine.js');
  const app = Fastify();
  app.get('/data/:mode', async request => {
    await new Promise(resolve => setTimeout(resolve, request.params.mode === 'settle' ? 160 : 2600));
    return { ok: true };
  });
  app.get('/', async (_request, reply) => reply.type('text/html').send(`<!doctype html><main id="shell">
    <button id="settle" onclick="begin('settle')">Start settling</button>
    <button id="busy" onclick="begin('busy')">Start background work</button>
    <button id="hydrate" onclick="hydrate(true)">Hydrate</button>
    <button id="stuck" onclick="hydrate(false)">Stay busy</button>
    <button id="use" onclick="output.textContent = settled ? 'Settled' : 'Proceeding'; output.dataset.uses = ++uses">Use controls</button>
    <output id="output">Ready</output></main><script>
      let settled = true, uses = 0;
      function begin(mode) { settled = false; fetch('/data/' + mode).then(response => response.json()).then(() => { settled = true; }); }
      function hydrate(clears) {
        settled = false;
        const shell = document.querySelector('#shell');
        shell.setAttribute('aria-busy', 'true');
        if (clears) setTimeout(() => { settled = true; shell.removeAttribute('aria-busy'); }, 180);
      }
    </script>`));
  const base = await app.listen({ host: '127.0.0.1', port: 0 });
  const session = createWebRunSession({
    engine_run_id: 'spa-readiness', browser: 'chromium', headless: true, web_engine: { active: 'playwright' },
    environment: { base_url: base }, run_timeout_seconds: 16, max_repair_attempts: 0,
    timeouts: { action_timeout_ms: 2000, assertion_timeout_ms: 2000, domcontentloaded_wait_ms: 300, network_idle_wait_ms: 350 },
    artifact_policy: { trace_mode: 'off', video_mode: 'off', screenshot_on_failure: false, capture_console: false, capture_network: false }, steps: []
  });
  t.after(async () => { await session.stop('failed'); await app.close(); await rm(root, { recursive: true, force: true }); });
  await session.start();
  let order = 0;
  const run = (automation_code, action) => session.runStep({ id: `spa-${++order}`, order, step_type: 'web', action: action ?? 'Fixture section', automation_code });
  assert.equal((await run('await expect(page.locator("#output")).toHaveText("Ready");')).status, 'passed');

  assert.equal((await run('await Promise.all([page.waitForRequest("**/data/settle"), page.locator("#settle").click()]);')).status, 'passed');
  const settled = await run(undefined, 'Click #use');
  assert.equal(settled.status, 'passed', settled.note);
  assert.ok(settled.web_detail.readiness_waits.some(wait => wait.state === 'application_requests' && wait.status === 'ready'));
  assert.equal((await run('await expect(page.locator("#output")).toHaveText("Settled");')).status, 'passed');

  const busy = await run('await Promise.all([page.waitForRequest("**/data/busy"), page.locator("#busy").click()]); await page.getByRole("button",{name:"Use controls"}).click(); await expect(page.locator("#output")).toHaveText("Proceeding");');
  assert.equal(busy.status, 'passed', busy.note);
  assert.ok(busy.web_detail.readiness_waits.some(wait => wait.state === 'application_requests' && wait.status === 'timed_out'));
  const required = await run('await page.locator("#absent").waitFor({state:"attached",timeout:120}); await page.locator("#use").click();');
  assert.equal(required.status, 'failed');
  assert.match(required.note, /120ms/);
  assert.equal((await run('await expect(page.locator("#output")).toHaveText("Proceeding"); await expect(page.locator("#output")).toHaveAttribute("data-uses", "2");')).status, 'passed');

  const subsequent = await run('await Promise.all([page.waitForRequest("**/data/settle"), page.locator("#settle").click()]); await page.locator("#use").click();');
  assert.equal(subsequent.status, 'passed', subsequent.note);
  assert.ok(subsequent.web_detail.readiness_waits.some(wait => wait.state === 'application_requests' && wait.status === 'ready'),
    'A completed AJAX request settles even while the previously observed background request is open.');

  const hydrated = await run('await page.locator("#hydrate").click(); await web.click("#use"); await expect(page.locator("#output")).toHaveText("Settled");');
  assert.equal(hydrated.status, 'passed', hydrated.note);
  assert.ok(hydrated.web_detail.readiness_waits.some(wait => wait.state === 'application_busy' && wait.status === 'ready'));
  const optional = await run('await page.locator("#stuck").click(); await page.locator("#use").click(); await expect(page.locator("#output")).toHaveText("Proceeding");');
  assert.equal(optional.status, 'passed', optional.note);
  assert.ok(optional.web_detail.readiness_waits.some(wait => wait.state === 'application_busy' && wait.status === 'timed_out'));
});

test('keyword actions share a locator budget and use the actionability appropriate to each control', { timeout: 16000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'hellotest-actionable-'));
  process.env.ARTIFACT_ROOT = root;
  const { createWebRunSession } = await import('../../dist/lib/webEngine.js');
  const app = Fastify();
  const openAssets = new Set();
  let unblockParser = () => {};
  app.get('/image', async (_request, reply) => {
    reply.hijack();
    reply.raw.writeHead(200, { 'content-type': 'image/gif' });
    reply.raw.write('GIF89a');
    openAssets.add(reply.raw);
    reply.raw.once('close', () => openAssets.delete(reply.raw));
  });
  app.get('/', async (_request, reply) => reply.type('text/html').send(`<!doctype html>
    <img src="/image"><output id="result">Waiting</output>
    <button id="other" onclick="result.textContent='Wrong'">Save changes later</button>
    <input id="entry" value="Initial " readonly disabled><input id="file" type="file" hidden>
    <div id="ambiguous"><input><input></div>`));
  app.get('/early-control', async (_request, reply) => reply.type('text/html').send(`<!doctype html>
    <button id="early" onclick="document.querySelector('output').textContent=document.readyState">Readiness</button>
    <output></output><script src="/blocked-parser"></script>`));
  app.get('/blocked-parser', async (_request, reply) => {
    await new Promise(resolve => { unblockParser = resolve; });
    return reply.type('text/javascript').send('void 0');
  });
  const base = await app.listen({ host: '127.0.0.1', port: 0 });
  const session = createWebRunSession({
    engine_run_id: 'actionability-budget', browser: 'chromium', headless: true, web_engine: { active: 'playwright' },
    environment: { base_url: base }, run_timeout_seconds: 15, max_repair_attempts: 0,
    timeouts: { action_timeout_ms: 1800, assertion_timeout_ms: 800, domcontentloaded_wait_ms: 800, network_idle_wait_ms: 1500 },
    artifact_policy: { trace_mode: 'off', video_mode: 'off', screenshot_mode: 'off' }, steps: []
  });
  t.after(async () => {
    unblockParser();
    await session.stop('failed');
    for (const asset of openAssets) asset.destroy();
    await app.close();
    await rm(root, { recursive: true, force: true });
  });
  await session.start();
  let order = 0;
  const run = automation_code => session.runStep({ id: `action-${++order}`, order, step_type: 'web', action: 'Fixture', automation_code });
  const startup = await run(`await web.expectUrl(${JSON.stringify(base + '/')}, {match:'equals',timeoutMs:250}); await expect(page.locator("#result")).toHaveText("Waiting");`);
  assert.equal(startup.status, 'passed', startup.note);
  assert.equal(openAssets.size, 1);
  assert.ok(startup.web_detail.readiness_waits.some(wait => wait.state === 'domcontentloaded' && wait.status === 'ready'));
  assert.ok(startup.web_detail.readiness_waits.every(wait => wait.state !== 'networkidle' && wait.state !== 'application_requests'));
  const urlMismatch = await run(`await web.expectUrl(${JSON.stringify(base)}, {match:'equals',timeoutMs:250});`);
  assert.equal(urlMismatch.status, 'failed', 'An exact URL assertion rejects a substring.');
  for (const state of ['load', 'networkidle']) {
    const explicit = await run(`await page.waitForLoadState(${JSON.stringify(state)}, {timeout:200});`);
    assert.equal(explicit.status, 'failed');
    assert.match(explicit.note, /Timeout 200ms/);
  }
  for (const asset of openAssets) asset.end();
  const fullyLoaded = await run(`await web.waitForLoadState('load', {timeoutMs:1200});
    await page.waitForLoadState('networkidle', {timeout:1500});
    expect(await page.evaluate(() => document.readyState)).toBe('complete');`);
  assert.equal(fullyLoaded.status, 'passed', fullyLoaded.note);

  const click = await run(`await page.evaluate(() => {
    const button = document.createElement('button');
    button.hidden = true; button.disabled = true; button.textContent = 'Save changes';
    button.onclick = () => { document.querySelector('#result').textContent = 'Saved'; };
    setTimeout(() => document.body.append(button), 60);
    setTimeout(() => { button.hidden = false; }, 140);
    setTimeout(() => { button.disabled = false; }, 260);
  });
  await web.click('getByRole("button", {name:"Save changes", exact:true})');
  await expect(page.locator('#result')).toHaveText('Saved');`);
  assert.equal(click.status, 'passed', click.note);
  const natural = await run('await web.click("Save changes"); await expect(page.locator("#result")).toHaveText("Saved");');
  assert.equal(natural.status, 'passed', natural.note);

  const fill = await run(`await page.evaluate(() => setTimeout(() => {
    const input = document.querySelector('#entry'); input.readOnly = false; input.disabled = false; input.focus(); input.setSelectionRange(input.value.length, input.value.length);
  }, 140));
  await web.fill('#entry', 'updated', {type:'char-by-char',clear:false});
  await expect(page.locator('#entry')).toHaveValue('Initial updated');`);
  assert.equal(fill.status, 'passed', fill.note);
  const inputFile = join(root, 'test-input.txt');
  await writeFile(inputFile, 'fixture');
  const upload = await run(`await web.setInputFiles('#file', ${JSON.stringify(inputFile)}); await expect(page.locator('#file')).toHaveValue(/test-input\.txt$/);`);
  assert.equal(upload.status, 'passed', upload.note);

  const ambiguous = await run('await web.fill("#ambiguous", "never");');
  assert.equal(ambiguous.status, 'failed');
  assert.match(ambiguous.note, /strict mode violation/);
  const started = performance.now();
  const missing = await run('await web.click("Missing printable action", {timeoutMs:300});');
  assert.equal(missing.status, 'failed');
  assert.match(missing.note, /Timeout 300ms/);
  assert.ok(performance.now() - started < 1350, 'Natural-language lookup shares a single action allowance across locator candidates.');

  const partialDocument = await run('await web.goto("/early-control");');
  assert.equal(partialDocument.status, 'passed', partialDocument.note);
  assert.ok(partialDocument.web_detail.readiness_waits.some(wait => wait.state === 'domcontentloaded' && wait.status === 'timed_out'));
  setTimeout(unblockParser, 180);
  const nextAction = await run('await web.click("#early"); await expect(page.locator("output")).toHaveText(/^(?:interactive|complete)$/);');
  assert.equal(nextAction.status, 'passed', nextAction.note);
  assert.ok(nextAction.web_detail.readiness_waits.some(wait => wait.state === 'domcontentloaded' && wait.status === 'ready'));
});
