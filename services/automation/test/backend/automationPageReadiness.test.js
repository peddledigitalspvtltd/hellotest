const test = require('node:test');
const assert = require('node:assert/strict');
const readiness = require('../../backend/lib/upstream/automationPageReadiness');
const { buildWithUpstreamPlaywright } = require('../../backend/lib/upstream/automationUpstreamEngineer');
const { inspectExecutablePlan } = require('../../backend/services/automationReadiness.service');

const startUrl = 'https://app.test/';
const goto = `await page.goto(${JSON.stringify(startUrl)});`;
const result = (text, code = '') => ({ content: [{ type: 'text', text: `${code ? `### Ran Playwright code\n\`\`\`js\n${code}\n\`\`\`\n` : ''}### Page\n- Page URL: https://app.test/login\n- Page Title: Test\n${text}` }] });
const blank = '### Snapshot\n```yaml\n\n```';
const form = '### Snapshot\n```yaml\n- main [ref=e1]:\n  - textbox "Email" [ref=e2]\n  - textbox "Password" [ref=e3]\n  - button "Sign in" [ref=e4]\n```';
const home = '### Snapshot\n```yaml\n- main [ref=e1]:\n  - heading "Sprints" [ref=e2]\n```';
const tools = [
  { name: 'browser_click', inputSchema: { type: 'object', properties: { ref: { type: 'string' } }, required: ['ref'], additionalProperties: false } },
  { name: 'browser_type', inputSchema: { type: 'object', properties: { ref: { type: 'string' }, text: { type: 'string' } }, required: ['ref', 'text'], additionalProperties: false } },
  { name: 'browser_snapshot', inputSchema: { type: 'object', properties: {}, additionalProperties: false } }
];

test('only an empty snapshot section counts as blank, never an error or a page with content', () => {
  assert.equal(readiness.isBlankSnapshot(result(blank)), true);
  assert.equal(readiness.isBlankSnapshot(result('### Snapshot\n```yaml\n```')), true);
  assert.equal(readiness.isBlankSnapshot(result(form)), false);
  assert.equal(readiness.isBlankSnapshot({ isError: true, content: [{ type: 'text', text: '### Error\nboom' }] }), false);
  assert.equal(readiness.isBlankSnapshot(result('no snapshot header here')), false);
  assert.equal(readiness.looksLikeSignInUrl('https://app.test/login'), true);
  assert.equal(readiness.looksLikeSignInUrl('https://app.test/auth/callback?x=1'), true);
  assert.equal(readiness.looksLikeSignInUrl('https://app.test/blog/loginless'), false);
  assert.equal(readiness.pageUrlOf(result(blank)), 'https://app.test/login');
});

const ENV = 'HELLOTEST_R_PASSWORD';
const bindings = { parameterValues: { 'r.username': 'fixture@example.test' }, references: { '@r.password': ENV }, secretBindings: { [ENV]: 'r.password' }, secrets: { [ENV]: 'Synthetic fixture password' } };
const emailWrite = 'await page.getByLabel("Email",{exact:true}).fill(params["r.username"]);';
const passwordWrite = 'await page.getByLabel("Password",{exact:true}).fill(params["r.password"]);';
const signInClick = 'await page.getByRole("button",{name:"Sign in",exact:true}).click();';
const verify = 'await expect(page.getByRole("heading",{name:"Sprints"})).toBeVisible();';
const step = { id: 'open', step_order: 1, step_type: 'web', action: 'Confirm the application shows a specific project as selected', expected_result: 'A project is indicated', parameter_references: [] };

function harness({ snapshots, actor }) {
  const events = [], calls = [], requests = [];
  let reads = 0;
  const run = () => buildWithUpstreamPlaywright({ steps: [step], startUrl, interactive: true, parameterBindings: bindings, pageSettleDelaysMs: [0, 0, 0],
    browser: { tools, close: async () => {}, call: async (name, args) => {
      calls.push({ name, args });
      if (name === 'browser_navigate') return result(snapshots[0], goto);
      if (name === 'browser_snapshot') { reads += 1; return result(snapshots[Math.min(reads, snapshots.length - 1)]); }
      if (name === 'browser_type') return result(form, args.ref === 'e2' ? emailWrite : `await page.getByLabel("Password",{exact:true}).fill(process.env.${ENV});`);
      return result(home, signInClick);
    } },
    complete: async request => {
      requests.push(request);
      if (request.phase === 'upstream_browser_actor') return actor(request, requests.filter(item => item.phase === 'upstream_browser_actor').length);
      if (request.phase === 'upstream_source') return { automation_code: [goto, emailWrite, passwordWrite, signInClick, verify].join('\n') };
      const payload = JSON.parse(request.prompt.slice(request.prompt.indexOf('{"task":')));
      return { schema: 'hellotest.playwrightInstructionMapping.v1', steps: payload.steps.map(item => ({ step_id: item.step_id, source_sha256: item.source_sha256,
        instructions: item.operations.map(op => ({ operation_id: op.operation_id, kind: op.kind, depth: op.depth, label: 'Native operation', args: [] })) })) };
    },
    validate: inspectExecutablePlan, onSection: async () => {}, onProgress: async event => events.push(event) });
  return { run, events, calls, requests };
}
const signIn = count => count === 1 ? { tool_calls: [{ name: 'browser_type', arguments: { ref: 'e2', text: '@r.username' } }, { name: 'browser_type', arguments: { ref: 'e3', text: '@r.password' } }] }
  : count === 2 ? { tool: { name: 'browser_click', arguments: { ref: 'e4' } } } : { done: true };

test('the live failure: a sign-in page that draws late is waited for, so the model sees the form and signs in with the environment credentials', async () => {
  const f = harness({ snapshots: [blank, blank, form], actor: (request, count) => {
    const packet = JSON.parse(request.prompt);
    if (count === 1) {
      assert.equal(packet.page_state, undefined, 'by now the page has rendered, so the model is not told it is blank');
      assert.ok(packet.sign_in_setup, 'the wall was recognised from the rendered form');
      assert.ok(packet.private_parameter_tokens['@r.password']);
      assert.match(JSON.stringify(packet.latest_observation), /textbox \\"Password\\"/);
    }
    return signIn(count);
  } });
  const result2 = await f.run();
  assert.equal(result2.browser_evidence.live_validation.status, 'observed');
  assert.equal(f.calls.filter(call => call.name === 'browser_snapshot').length >= 2, true, 'the host looked again');
  assert.ok(f.events.some(event => event.phase === 'automation.agent.page.settling'));
});

test('a page that stays empty at a sign-in address still authorizes sign-in, and a blocker reported from it is sent back to look again', async () => {
  let decisions = 0;
  const f = harness({ snapshots: [blank, blank, blank, blank, form], actor: (request, count) => {
    decisions += 1;
    const packet = JSON.parse(request.prompt);
    if (decisions === 1) {
      assert.equal(packet.page_state.status, 'blank');
      assert.ok(packet.sign_in_setup, 'the sign-in address is enough to authorize the credentials');
      return { section_blocker: { kind: 'application_blocker', reason: 'The app redirected to a login page and nothing shows the project.', evidence_ids: ['native-1', 'native-2'] } };
    }
    if (decisions === 2) {
      assert.equal(packet.host_feedback.code, 'AUTOMATION_UPSTREAM_BLANK_PAGE');
      return { tool: { name: 'browser_snapshot', arguments: {} } };
    }
    return signIn(decisions - 2);
  } });
  const built = await f.run();
  assert.equal(built.browser_evidence.live_validation.status, 'observed', 'the build recovered instead of stopping at an empty page');
});
