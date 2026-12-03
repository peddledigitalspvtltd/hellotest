const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { prepareRecorderReplayActions } = require("../../backend/lib/recording/automationRecorderReplayPlan");
const { validatePairedRecording } = require("../../backend/lib/build/automationPairedRecorder");
const file = require.resolve('../../backend/services/aiAutomationBuilder.service');
const database = { prepare: () => ({ all: async () => [], get: async () => null, run: async () => ({ changes: 1 }) }) };
const sandbox = { module: { exports: {} }, exports: {}, process, URL, Buffer, setTimeout, clearTimeout, console, require: id => {
 if (typeof id === 'string' && id.startsWith('./builder/')) return require('node:module').createRequire(require.resolve('@hellotest/automation/build'))(id);
 if (id.endsWith('/automationAuthoringAdmission.service') || id === '@hellotest/automation/authoring-admission') return {withBuild:async(_scope,reserve)=>reserve(),withRecorder:async(_scope,reserve)=>reserve(),assertNoRecorder:async()=>({state:'idle'})};

  if (id.endsWith('/db') || id.endsWith('/obsDb')) return database;
  if (id === 'crypto') return require('node:crypto');
  if (id.endsWith('/testStepAutomation')) return require('../../../platform/backend/src/utils/testStepAutomation');
  if (id.endsWith('/automationRecorderReplayPlan')) return require("../../backend/lib/recording/automationRecorderReplayPlan");
  if (id.endsWith('/automationRecorderActions')) return require("../../backend/lib/recording/automationRecorderActions");
  if (id.endsWith('/automationRecordedProgram')) return require("../../backend/lib/browser/automationRecordedProgram");
  return {};
} };
vm.runInNewContext(fs.readFileSync(file, 'utf8') + '\nmodule.exports={buildRecorderStepCandidate,buildRecorderStepCandidates,normalizeCapturedActions};', sandbox, { filename: file });
const host = sandbox.module.exports;
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
const readiness = { waitForRecordedReadiness: async () => {}, waitForRecordedTarget: async () => {} };
const event = (index, type, fields = {}) => ({ index, type, page_id: 'main', ...fields });
const unsupported = error => error.code === 'AUTOMATION_RECORDER_REPLAY_UNSUPPORTED' && error.statusCode === 422 && /Existing instructions were retained/.test(error.message);

test('browser lifecycle events never become keyboard Tab, while a real Tab remains executable', () => {
  const candidates = host.buildRecorderStepCandidates([
    event(1, 'tab', { locator: 'browser.tab', text: 'Tab opened', source: 'browser' }),
    event(2, 'navigation', { url: 'https://fixture.test/form', source: 'remote-control' }),
    event(3, 'tab', { locator: '#name', text: 'Tab', value: 'Tab', source: 'page-recorder' }),
    event(4, 'tab', { locator: 'browser.tab', text: 'Tab closed', source: 'browser' })
  ]);
  assert.deepEqual(Array.from(candidates, candidate => candidate.source_action_index), [2, 3]);
  assert.equal(candidates.filter(candidate => /keyboard\.press\("Tab"\)/.test(candidate.automation_code)).length, 1);
});

test('a clicked submit and redirect are saved once and only their final route is awaited', async () => {
  const candidates = host.buildRecorderStepCandidates([
    event(1, 'navigation', { url: 'https://fixture.test/form', source: 'remote-control' }),
    event(2, 'click', { locator: '#save', source: 'page-recorder' }),
    event(3, 'submit', { locator: '#form', source: 'page-recorder' }),
    event(4, 'navigation', { url: 'https://fixture.test/redirect', source: 'browser' }),
    event(5, 'navigation', { url: 'https://fixture.test/saved', source: 'browser' })
  ]);
  const calls = [];
  await new AsyncFunction('page', 'web', candidates.map(candidate => candidate.automation_code).join('\n'))({
    goto: async url => calls.push(['goto', url]), locator: target => ({ click: async () => calls.push(['click', target]) }),
    waitForURL: async (...args) => calls.push(['wait', ...args])
  }, readiness);
  assert.deepEqual(calls, [['goto', 'https://fixture.test/form'], ['click', '#save'], ['wait', 'https://fixture.test/saved', { waitUntil: 'commit' }]]);
  assert.equal(candidates.some(candidate => /#form/.test(candidate.automation_code)), false);
});

test('explicit recorder navigation remains an action after an earlier click', () => {
  const plan = prepareRecorderReplayActions([event(1, 'click', { locator: '#button' }), event(2, 'navigation', { source: 'remote-control', url: 'https://fixture.test/another' }), event(3, 'navigation', { source: 'browser', url: 'https://fixture.test/another' })]);
  assert.equal(plan[1].replay_navigation, 'action');
  assert.equal(plan.length, 2);
});

test('absolute viewport and element scrolling retains zero coordinates and replaces duplicate wheel input', async () => {
  const candidates = host.buildRecorderStepCandidates([
    event(1, 'scroll', { source: 'remote-control', value: '{"delta_x":100,"delta_y":200}' }),
    event(2, 'scroll', { source: 'page-recorder', locator: 'viewport', value: '{"x":0,"y":240,"target":"viewport"}' }),
    event(3, 'click', { locator: '#next' }),
    event(4, 'scroll', { source: 'page-recorder', locator: '#panel', value: '{"x":10,"y":0,"target":"element"}' })
  ]);
  assert.deepEqual(Array.from(candidates, candidate => candidate.source_action_index), [2, 3, 4]);
  const calls = [];
  await new AsyncFunction('page', 'web', candidates.map(candidate => candidate.automation_code).join('\n'))({
    evaluate: async (_fn, position) => calls.push(['viewport', position]),
    locator: target => ({ click: async () => calls.push(['click', target]), evaluate: async (_fn, position) => calls.push(['element', target, position]) }),
    mouse: { wheel: async () => { throw new Error('A physical scroll was duplicated'); } }
  }, readiness);
  assert.deepEqual(calls, [['viewport', { x: 0, y: 240 }], ['click', '#next'], ['element', '#panel', { x: 10, y: 0 }]]);
  for (const candidate of candidates) assert.doesNotThrow(() => require("../../backend/lib/build/automationGeneratedProgram").normalizeGeneratedProgram(candidate.automation_code));
});

test('valid coordinate clicks keep their exact viewport point and human labels never become selectors', async () => {
  const candidate = host.buildRecorderStepCandidate(event(1, 'click', { x: 0, y: 25, text: 'Click at 0,25' }), 1);
  const calls = [];
  await new AsyncFunction('page', candidate.automation_code)({ mouse: { click: async (...args) => calls.push(args) } });
  assert.deepEqual(calls, [[0, 25]]);
  for (const type of ['click', 'fill', 'upload', 'select', 'check']) {
    assert.throws(() => host.buildRecorderStepCandidate(event(1, type, { text: 'Human label', value: 'value' }), 1), unsupported);
    assert.throws(() => prepareRecorderReplayActions([event(1, type, { text: 'Human label', value: 'value' })]), unsupported);
  }
});

test('ordered recorder alternatives compile into native locators within the same verified frame', async () => {
  const frame = { frame_scope: 'child', frame_path: ['iframe#outer', 'iframe#inner'],
    frame_url: 'https://fixture.test/details', url: 'https://fixture.test/form' };
  const [action] = host.normalizeCapturedActions([event(1, 'click', { ...frame, locator: 'button#confirm',
    locator_alternatives: ['getByRole("button", { name: "Confirm", exact: true })', 'getByTestId("confirm-order")', 'button#confirm'] })]);
  assert.deepEqual(Array.from(action.locator_alternatives), [
    'getByRole("button", { name: "Confirm", exact: true })', 'getByTestId("confirm-order")'
  ]);
  const [{ automation_code: code }] = host.buildRecorderStepCandidates([action]);
  assert.doesNotThrow(() => require('../../backend/lib/build/automationGeneratedProgram').normalizeGeneratedProgram(code));
  assert.match(code, /web\.resolveRecordedTarget\(\[page\.frameLocator\("iframe#outer"\)\.frameLocator\("iframe#inner"\)\.locator\("button#confirm"\),/);
  const calls = [];
  const scoped = {
    frameLocator: selector => { calls.push(['frame', selector]); return scoped; },
    locator: selector => selector,
    getByRole: (role, options) => [role, options],
    getByTestId: value => value
  };
  const resolved = { click: async () => calls.push(['click']) };
  await new AsyncFunction('page', 'web', code)(scoped, {
    resolveRecordedTarget: async candidates => { calls.push(['resolve', candidates]); return resolved; },
    waitForRecordedTarget: async (target, readiness) => calls.push(['wait', target === resolved, readiness])
  });
  assert.deepEqual(calls, [
    ['frame', 'iframe#outer'], ['frame', 'iframe#inner'], ['frame', 'iframe#outer'], ['frame', 'iframe#inner'], ['frame', 'iframe#outer'], ['frame', 'iframe#inner'],
    ['resolve', ['button#confirm', ['button', { exact: true, name: 'Confirm' }], 'confirm-order']], ['wait', true, 'visible-enabled'], ['click']
  ]);
});

test('invalid, broad and positional alternatives cannot change an older direct locator', () => {
  const alternatives = [
    'iframe >> internal:control=enter-frame >> #target', 'button:nth-child(2)', 'button:has-text("Confirm")', 'getByRole("button")',
    'button', 'button[type="submit"]', 'html > body > section > button', 'button[style="color: #fff"]', 'input[autocomplete="off"]',
    'getByText("Confirm", { exact: false })', 'getByText(params["r.confirm"])', 'getByText("@r.confirm")', 'getByText("@confirm")',
    'getByText("Confirm").first()', 'getByText("Confirm"); maliciousCall()', ' #safe ', 'x'.repeat(1_001)
  ];
  for (const alternative of alternatives) {
    const candidate = host.buildRecorderStepCandidate(event(1, 'click', { locator: '#safe', locator_alternatives: [alternative] }), 1);
    assert.match(candidate.automation_code, /const target = page\.locator\("#safe"\);/);
    assert.doesNotMatch(candidate.automation_code, /resolveRecordedTarget|maliciousCall/);
  }
});

test('alternative CSS retains deliberate contracts and exact text within a verified scope', () => {
  const candidate = host.buildRecorderStepCandidate(event(1, 'click', { locator: 'button#confirm', locator_alternatives: [
    'button[data-test-id="confirm"]', 'button[aria-description="Confirm current order"]', 'form[name="order"] button:text-is("Confirm")'
  ] }), 1);
  assert.match(candidate.automation_code, /web\.resolveRecordedTarget/);
  for (const contract of ['data-test-id', 'aria-description', ':text-is']) assert.ok(candidate.automation_code.includes(contract));
});

test('popup, embedded-frame, unsupported drag and malformed scroll recordings fail before compilation', () => {
  for (const actions of [
    [event(1, 'click', { locator: '#open' }), event(2, 'tab', { locator: 'browser.tab', text: 'Tab opened', page_id: 'popup' })],
    [event(1, 'fill', { locator: '#name', frame_scope: 'child', frame_url: 'https://fixture.test/frame' })],
    [event(1, 'drag', { locator: '#source' }), event(2, 'drop', { locator: '#target' })],
    [event(1, 'scroll', { locator: 'viewport', value: '{"x":"12","y":20}' })],
    [event(1, 'submit', { locator: '#form' })]
  ]) assert.throws(() => host.buildRecorderStepCandidates(actions), unsupported);
});

test('paired capture and normalization retain frame context so unsupported frames cannot silently become page locators', () => {
  const actions = [event(1, 'fill', { locator: '#name', value: 'data', frame_scope: 'child', frame_url: 'https://fixture.test/frame' })];
  const metadata = { local_transport: 'paired-agent', test_case_id: 'case', recorder_session_id: 'recording', recorder_case_revision: 1 };
  const capture = validatePairedRecording({ transaction: { created_by: 'user', project_id: 'project' }, metadata,
    testCase: { id: 'case', project_id: 'project', revision: 1 }, sessionId: 'session', recordingId: 'recording', userId: 'user',
    capture: { id: 'session', purpose: 'automation-recording', status: 'stopped', actions } });
  const normalized = host.normalizeCapturedActions(capture.actions);
  assert.equal(normalized[0].frame_scope, 'child');
  assert.equal(normalized[0].frame_url, 'https://fixture.test/frame');
  assert.throws(() => host.buildRecorderStepCandidates(normalized), unsupported);
});

test('nested same-origin recordings keep element, keyboard and scroll mutations inside their observed frames', async () => {
  const frame = { frame_scope: 'child', frame_path: ['iframe#outer', 'iframe[data-testid="detail"]'],
    frame_url: 'https://fixture.test/detail', url: 'https://fixture.test/form' };
  const actions = host.normalizeCapturedActions([
    event(1, 'fill', { ...frame, locator: 'getByLabel("Name")', value: 'Nested' }),
    event(2, 'press', { ...frame, locator: 'getByLabel("Name")', text: 'Enter' }),
    event(3, 'navigation', { ...frame, source: 'page-recorder' }),
    event(4, 'scroll', { ...frame, locator: 'viewport', value: '{"x":0,"y":90,"target":"viewport"}' }),
    event(5, 'click', { locator: '#main', url: 'https://fixture.test/form' })
  ]);
  const calls = [];
  const scopes = (path = []) => ({
    frameLocator: owner => scopes([...path, owner]),
    getByLabel: (label, options) => ({
      fill: async value => calls.push(['fill', path, label, options.exact, value]),
      press: async key => calls.push(['press', path, label, key])
    }),
    locator: selector => ({
      click: async () => calls.push(['click', path, selector]),
      evaluate: async (read, position) => read({ ownerDocument: { defaultView: { scrollTo: value => calls.push(['scroll', path, selector, value]) } } }, position)
    })
  });
  const model = { byActionIndex: new Map([[1, { persisted: true, reference: 'Form.OutOfFrame' }]]) };
  const candidates = host.buildRecorderStepCandidates(actions, model);
  assert.deepEqual(candidates.map(candidate => candidate.source_action_index), [1, 2, 4, 5]);
  const code = candidates.map(candidate => candidate.automation_code).join('\n');
  assert.doesNotMatch(code, /Form\.OutOfFrame|\/detail|waitForTimeout/);
  await new AsyncFunction('page', 'web', code)(scopes(), readiness);
  assert.deepEqual(calls, [
    ['fill', frame.frame_path, 'Name', true, 'Nested'],
    ['press', frame.frame_path, 'Name', 'Enter'],
    ['scroll', frame.frame_path, 'html', { left: 0, top: 90, behavior: 'instant' }],
    ['click', [], '#main']
  ]);
});

test('identical selectors in two frames remain separate and invalid frame paths cannot fall back to the main page', () => {
  const frame = { frame_scope: 'child', frame_path: ['iframe#first'], frame_url: 'https://fixture.test/detail', url: 'https://fixture.test/form' };
  assert.equal(host.buildRecorderStepCandidates([
    event(1, 'fill', { ...frame, locator: '#email', value: 'A' }),
    event(2, 'fill', { ...frame, frame_path: ['iframe#second'], locator: '#email', value: 'B' })
  ]).length, 2);
  for (const action of [
    event(1, 'click', { ...frame, locator: '#target', frame_url: 'https://foreign.test/frame' }),
    event(1, 'click', { ...frame, locator: '#target', frame_path: ['iframe >> body'] }),
    event(1, 'click', { ...frame, locator: '#target', frame_path: ['#a','#b','#c','#d'] }),
    event(1, 'click', { ...frame, x: 20, y: 30 }),
    event(1, 'press', { ...frame, locator: 'keyboard', text: 'Enter' })
  ]) assert.throws(() => host.buildRecorderStepCandidates([action]), unsupported);
});

test('owned popups switch by semantic URL and replay the opening action once', async () => {
  const main = 'https://fixture.test/form', popup = 'https://fixture.test/detail';
  const events = [
    event(1, 'navigation', { source: 'remote-control', url: main }),
    event(2, 'click', { locator: '#open', url: main }),
    event(3, 'tab', { page_id: 'popup', locator: 'browser.tab', text: 'Tab opened', source: 'browser', opener_page_id: 'main', url: 'about:blank' }),
    event(4, 'navigation', { page_id: 'popup', source: 'browser', url: popup }),
    event(5, 'fill', { page_id: 'popup', locator: '#shared', value: 'Popup input', url: popup }),
    event(6, 'click', { locator: '#shared', url: main })
  ];
  const candidates = host.buildRecorderStepCandidates(host.normalizeCapturedActions(events));
  assert.deepEqual(candidates.map(row => row.source_action_index), [1, 2, 5, 6]);
  const calls = [];
  let selected = 'main';
  await new AsyncFunction('page', 'web', candidates.map(row => row.automation_code).join('\n'))({
    goto: async url => calls.push(['goto', url]),
    locator: locator => ({
      click: async () => calls.push(['click', selected, locator]),
      fill: async value => calls.push(['fill', selected, locator, value])
    })
  }, {
    ...readiness,
    switchTab: async target => {
      calls.push(['switch', target.identity.url, target.opener]);
      assert.equal(target.identity.schema, 'hellotest.tab-identity.v1');
      selected = target.identity.url === popup ? 'popup' : 'main';
    }
  });
  assert.deepEqual(calls, [
    ['goto', main], ['click', 'main', '#open'], ['switch', popup, 'current'],
    ['fill', 'popup', '#shared', 'Popup input'], ['switch', main, undefined], ['click', 'main', '#shared']
  ]);
  for (const variants of [
    events.map(row => row.index === 2 ? { ...row, type: 'fill', value: 'No opener action' } : row),
    events.map(row => row.index >= 4 && row.page_id === 'popup' ? { ...row, url: main } : row),
    events.map(row => row.page_id === 'popup' && row.url === popup ? { ...row, url: 'https://foreign.test/detail' } : row)
  ]) assert.throws(() => host.buildRecorderStepCandidates(variants), unsupported);
});

test('first selection of a sibling popup verifies its opener before switching and preserves both close paths', async () => {
  const main = 'https://fixture.test/form';
  const first = 'https://fixture.test/detail?name=first';
  const second = 'https://fixture.test/detail?name=second';
  const tab = (index, page_id, url, text, source = 'browser', opener_page_id) =>
    event(index, 'tab', { page_id, url, locator: 'browser.tab', text, source, opener_page_id });
  const events = [
    event(1, 'navigation', { source: 'remote-control', url: main }),
    event(2, 'click', { locator: '#open-first', url: main }),
    tab(3, 'first', first, 'Tab opened', 'browser', 'main'),
    event(4, 'click', { locator: '#open-second', url: main }),
    tab(5, 'second', second, 'Tab opened', 'browser', 'main'),
    tab(6, 'first', first, 'Tab activated', 'remote-control'),
    tab(7, 'second', second, 'Tab activated', 'remote-control'),
    event(8, 'click', { page_id: 'second', locator: '#done', url: second }),
    tab(9, 'second', second, 'Tab closed'),
    tab(10, 'first', first, 'Tab activated', 'remote-control'),
    tab(11, 'first', first, 'Tab closed'),
    tab(12, 'first', first, 'Tab closed', 'remote-control'),
    event(13, 'click', { locator: '#resume', url: main })
  ];
  const candidates = host.buildRecorderStepCandidates(host.normalizeCapturedActions(events));
  assert.deepEqual(candidates.map(row => row.source_action_index), [1, 2, 4, 6, 7, 8, 9, 10, 12, 13]);
  const calls = [];
  let selected = main;
  await new AsyncFunction('page', 'web', candidates.map(row => row.automation_code).join('\n'))({
    goto: async url => calls.push(['goto', url]),
    locator: locator => ({ click: async () => calls.push(['click', selected, locator]) })
  }, {
    ...readiness,
    switchTab: async target => {
      if (target.opener === 'current') assert.equal(selected, main);
      selected = target.identity.url;
      calls.push(['switch', selected, target.opener]);
    },
    waitForCurrentTabClosed: async () => calls.push(['wait-close', selected]),
    closeTab: async target => { calls.push(['close', target.identity.url]); selected = main; }
  });
  assert.deepEqual(calls, [
    ['goto', main], ['click', main, '#open-first'], ['click', main, '#open-second'],
    ['switch', first, 'current'], ['switch', main, undefined], ['switch', second, 'current'],
    ['click', second, '#done'], ['wait-close', second], ['switch', first, undefined],
    ['close', first], ['switch', main, undefined], ['click', main, '#resume']
  ]);
  assert.throws(() => host.buildRecorderStepCandidates(events.map(action =>
    action.page_id === 'second' ? { ...action, url: first } : action)), unsupported);
});

test('recording saves readiness separately from business assertions and retains the observed selector', async () => {
  const url = 'https://fixture.test/login';
  const candidates = host.buildRecorderStepCandidates([
    event(1, 'navigation', { url, source: 'remote-control' }),
    event(2, 'fill', { locator: 'input#email-input', value: '@r.email' }),
    event(3, 'click', { locator: 'button#login' }),
    event(4, 'upload', { locator: 'input#attachment', value: '@r.attachment' })
  ], { byActionIndex: new Map([[2, {
    persisted: true, reference: 'Login.Email', locator: 'getByRole("textbox", { name: "Email *", exact: true })'
  }]]) });
  const compiled = candidates.map(candidate => candidate.automation_code);
  for (const source of compiled) {
    const { normalizeGeneratedProgram, hasExecutableAssertion } = require('../../backend/lib/build/automationGeneratedProgram');
    assert.doesNotThrow(() => normalizeGeneratedProgram(source));
    assert.equal(hasExecutableAssertion(source), false);
  }
  assert.doesNotMatch(compiled[1], /Login\.Email|Email \*/);
  const calls = [];
  const run = new AsyncFunction('page', 'web', compiled.join('\n'));
  const page = {
    goto: async (url, options) => calls.push(['goto', url, options.waitUntil]),
    locator: selector => ({
      selector,
      fill: async value => calls.push(['fill', selector, value]),
      click: async () => calls.push(['click', selector]),
      setInputFiles: async value => calls.push(['upload', selector, value])
    })
  };
  const web = {
    waitForRecordedReadiness: async () => calls.push(['page readiness']),
    waitForRecordedTarget: async (target, state) => calls.push(['target readiness', target.selector, state])
  };
  await run(page, web);
  assert.deepEqual(calls, [
    ['goto', url, 'commit'], ['page readiness'],
    ['target readiness', 'input#email-input', 'editable'], ['fill', 'input#email-input', '@r.email'],
    ['target readiness', 'button#login', 'visible-enabled'], ['click', 'button#login'],
    ['target readiness', 'input#attachment', 'attached'], ['upload', 'input#attachment', '@r.attachment']
  ]);
  calls.length = 0;
  await assert.rejects(run(page, { ...web, waitForRecordedTarget: async () => { throw new Error('Editable field never became ready'); } }), /never became ready/);
  assert.deepEqual(calls, [['goto', url, 'commit'], ['page readiness']]);
});

test('an unverified DOM target cannot fall back to coordinates, including a correlated remote input', () => {
  const hostFallback = event(1, 'click', { x: 20, y: 30, source: 'remote-control', remote_input_id: 'remote' });
  const unverified = event(2, 'click', { x: 20, y: 30, source: 'page-recorder', remote_input_id: 'remote', unverified_target: true });
  assert.throws(() => host.buildRecorderStepCandidates([hostFallback, unverified]), unsupported);
  assert.throws(() => host.buildRecorderStepCandidate(unverified, 1), unsupported);
  const scoped = { frame_scope: 'child', frame_path: ['iframe#work'], frame_url: 'https://fixture.test/child', url: 'https://fixture.test/' };
  const candidates = host.buildRecorderStepCandidates([
    event(1, 'press', { text: 'Shift+Tab', source: 'remote-control', remote_input_id: 'key', frame_scope: 'child', unverified_target: true }),
    event(2, 'tab', { ...scoped, text: 'Tab', locator: '#field', source: 'page-recorder', remote_input_id: 'key' })
  ]);
  assert.equal(candidates.length, 1);
  assert.match(candidates[0].automation_code, /frameLocator\("iframe#work"\)/);
  assert.match(candidates[0].automation_code, /target\.press\("Shift\+Tab"\)/);
});

test('the physical click pair of a double-click is represented by one native double-click', () => {
  const actions = [event(1, 'click', { locator: '#item', click_count: 1 }), event(2, 'click', { locator: '#item', click_count: 2 }), event(3, 'dblclick', { locator: '#item', click_count: 2 })];
  const candidates = host.buildRecorderStepCandidates(actions);
  assert.equal(candidates.length, 1);
  assert.match(candidates[0].automation_code, /target\.dblclick\(\)/);
});

test('matching host and DOM key provenance emits one Enter or Tab and suppresses only its derived activation', () => {
  for (const key of ['Enter', 'Tab', 'Space']) {
    const plan = prepareRecorderReplayActions([
      event(1, key === 'Tab' ? 'tab' : 'press', { text: key, value: key, source: 'page-recorder', remote_input_id: 'owned-key', keyboard_activation_id: 'activation' }),
      ...(key === 'Tab' ? [] : [event(2, 'click', { locator: '#submit', source: 'page-recorder', click_count: 0, keyboard_activation_id: 'activation' })]),
      event(3, 'press', { text: key, source: 'remote-control', remote_input_id: 'owned-key' }),
      event(4, 'click', { locator: '#separate', source: 'page-recorder', click_count: 0 })
    ]);
    assert.deepEqual(plan.map(action => action.index), [1, 4], key);
  }
});

test('a remote modified key keeps the actual host chord in the original DOM-event slot', () => {
  const candidates = host.buildRecorderStepCandidates([
    event(1, 'tab', { text: 'Tab', source: 'page-recorder', remote_input_id: 'key' }),
    event(2, 'press', { text: 'Shift+Tab', source: 'remote-control', remote_input_id: 'key' })
  ]);
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0].source_action_index, 1);
  assert.match(candidates[0].automation_code, /keyboard\.press\("Shift\+Tab"\)/);
});

test('a DOM activation key follows the recorded control and tab navigation retains live focus', async () => {
  const candidates = host.buildRecorderStepCandidates([
    event(1, 'press', { text: 'Enter', locator: '#confirm', source: 'page-recorder' }),
    event(2, 'tab', { text: 'Tab', locator: '#confirm', source: 'page-recorder' }),
    event(3, 'press', { text: 'Escape', locator: '#cancel', source: 'page-recorder' })
  ]);
  const calls = [];
  const run = new AsyncFunction('page', 'web', candidates.map(candidate => candidate.automation_code).join('\n'));
  await run({
    keyboard: { press: async key => calls.push(['keyboard', key]) },
    locator: selector => ({ selector, press: async key => calls.push(['press', selector, key]) })
  }, {
    waitForRecordedTarget: async (target, state) => calls.push(['wait', target.selector, state])
  });
  assert.deepEqual(calls, [['wait', '#confirm', 'visible'], ['press', '#confirm', 'Enter'], ['keyboard', 'Tab'], ['keyboard', 'Escape']]);
});

test('only a browser locator from the same live viewer click replaces its coordinate fallback', () => {
  const actions = [
    event(1, 'click', { x: 10, y: 20, source: 'remote-control', remote_input_id: 'first' }),
    event(2, 'click', { locator: '#first', source: 'page-recorder', remote_input_id: 'first' }),
    event(3, 'click', { x: 30, y: 40, source: 'remote-control', remote_input_id: 'second' }),
    event(4, 'click', { locator: '#separate', source: 'page-recorder', remote_input_id: 'different' })
  ];
  const result = host.buildRecorderStepCandidates(actions);
  assert.deepEqual(Array.from(result, item => item.source_action_index), [2, 3, 4]);
  assert.match(result[1].automation_code, /page\.mouse\.click\(30, 40\)/);
});
