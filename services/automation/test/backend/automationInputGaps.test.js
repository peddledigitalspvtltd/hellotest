const test = require('node:test');
const assert = require('node:assert/strict');
const policy = require('../../backend/lib/upstream/automationInputPolicy');
const { buildWithUpstreamPlaywright } = require('../../backend/lib/upstream/automationUpstreamEngineer');
const { inspectExecutablePlan } = require('../../backend/services/automationReadiness.service');

const startUrl = 'https://app.test/';
const goto = `await page.goto(${JSON.stringify(startUrl)});`;
const verify = 'await expect(page.getByRole("status")).toHaveText("Saved");';
const page = (code, controls) => ({ content: [{ type: 'text', text: `### Ran Playwright code\n\`\`\`js\n${code}\n\`\`\`\n### Snapshot\n${controls}` }] });
const tools = [
  { name: 'browser_click', inputSchema: { type: 'object', properties: { ref: { type: 'string' } }, required: ['ref'], additionalProperties: false } },
  { name: 'browser_snapshot', inputSchema: { type: 'object', properties: {}, additionalProperties: false } }
];
const signIn = '- main [ref=e1]:\n  - textbox "Email" [ref=e2]\n  - textbox "Password" [ref=e3]\n  - button "Sign in" [ref=e4]';
const projectList = '- main [ref=e1]:\n  - heading "Projects" [ref=e2]\n  - link "Harbor Ridge" [ref=e3]\n  - link "Cedar Point" [ref=e4]';
const sprintStep = { id: 'open', step_order: 1, step_type: 'web', action: "Enter sprint dates: Start Date = @t.start_date; End Date = @t.end_date", expected_result: 'The form accepts both dates',
  parameter_references: ['t.start_date', 't.end_date'] };

function harness({ steps, controls, actor, source, parameterBindings, call }) {
  const requests = [], saved = [];
  const run = () => buildWithUpstreamPlaywright({ steps, startUrl, interactive: true, parameterBindings,
    browser: { tools, call: async (name, args) => name === 'browser_navigate' ? page(goto, controls) : call(name, args), close: async () => {} },
    complete: async request => {
      requests.push(request);
      if (request.phase === 'upstream_browser_actor') return actor(request);
      if (request.phase === 'upstream_source') return source(request, requests.filter(item => item.phase === 'upstream_source').length);
      const payload = JSON.parse(request.prompt.slice(request.prompt.indexOf('{"task":')));
      return { schema: 'hellotest.playwrightInstructionMapping.v1', steps: payload.steps.map(step => ({ step_id: step.step_id, source_sha256: step.source_sha256,
        instructions: step.operations.map(op => ({ operation_id: op.operation_id, kind: op.kind, depth: op.depth, label: 'Native operation', args: [] })) })) };
    },
    validate: inspectExecutablePlan, onSection: async update => saved.push(update) });
  return { run, requests, saved };
}
const dates = { parameterValues: { 't.start_date': '2026-12-23', 't.end_date': '2027-01-06' } };
// What the model reported in the failed Sprint Automator run: values it was given, names it invented, and context it can choose.
const modelReport = { input_required: { reason: 'Sign In page: authentication, project and dates are required.',
  required_context: ['Authenticated session for the application (provide valid member credentials)', 'Selected project identity whose sprint view should be opened', 'Navigation path or entry URL to the sprint view'],
  required_parameters: ['t.start_date', 't.end_date', 'auth.email', 'auth.password', 'p.project_name'] } };

test('the failed run: a sign-in wall is reported as missing credentials only, never the supplied dates or an open project choice', async () => {
  const f = harness({ steps: [sprintStep], controls: signIn, parameterBindings: dates, call: () => assert.fail('no action'),
    actor: () => ({ section_blocker: { kind: 'missing_input', reason: 'The app presents a Sign In page and no credentials are provided.', evidence_ids: ['native-1'] } }),
    source: () => modelReport });
  await assert.rejects(f.run(), error => {
    assert.equal(error.code, 'AUTOMATION_DEPENDENCY_MISSING');
    const [gap] = error.blocked_steps;
    assert.deepEqual(gap.required_parameters, ['r.username', 'r.password'], 'only the credentials the environment must supply');
    assert.equal(gap.required_context.length, 1);
    assert.match(gap.required_context[0], /Add the variables username and password .* Test Environment/);
    assert.doesNotMatch(JSON.stringify(gap), /start_date|end_date|project_name|auth\.|Selected project|Navigation path/);
    return true;
  });
});

test('configured credentials turn the same wall into an instruction to add sign-in steps', async () => {
  const f = harness({ steps: [sprintStep], controls: signIn, call: () => assert.fail('no action'),
    parameterBindings: { parameterValues: { ...dates.parameterValues, 'r.username': 'admin@example.test' }, secretBindings: { HELLOTEST_R_PASSWORD: 'r.password' } },
    actor: () => ({ section_blocker: { kind: 'missing_input', reason: 'The app presents a Sign In page.', evidence_ids: ['native-1'] } }),
    source: () => modelReport });
  await assert.rejects(f.run(), error => {
    const [gap] = error.blocked_steps;
    assert.deepEqual(gap.required_parameters, [], 'nothing to configure: the values exist');
    assert.match(gap.required_context[0], /Add steps that sign in with @r\.username and @r\.password/);
    return true;
  });
});

test('a missing input that is really an open choice is sent back once and the agent picks an observed option', async () => {
  const step = { id: 'open', step_order: 1, step_type: 'web', action: 'Open any project from the list', expected_result: 'The project opens' };
  let decisions = 0;
  const f = harness({ steps: [step], controls: projectList,
    call: name => name === 'browser_click' ? page('await page.getByRole("link",{name:"Harbor Ridge",exact:true}).click();', '- status "Saved" [ref=e9]') : page(verify, projectList),
    actor: request => {
      decisions += 1;
      const packet = JSON.parse(request.prompt);
      if (decisions === 1) return { section_blocker: { kind: 'missing_input', reason: 'No project is specified; which project should be opened from the list?', evidence_ids: ['native-1'] } };
      if (decisions === 2) { assert.equal(packet.host_feedback.code, 'AUTOMATION_UPSTREAM_OPEN_CHOICE'); return { tool: { name: 'browser_click', arguments: { ref: 'e3' } } }; }
      return { done: true };
    },
    source: () => ({ automation_code: [goto, 'await page.getByRole("link",{name:"Harbor Ridge",exact:true}).click();', verify].join('\n') }) });
  const result = await f.run();
  assert.equal(result.browser_evidence.live_validation.status, 'observed', 'the section was built live, not blocked');
  assert.equal(f.saved.length, 1);
  assert.equal(decisions, 3);
});

test('the open-choice correction is offered once; a repeated report is accepted as a blocker', async () => {
  const step = { id: 'open', step_order: 1, step_type: 'web', action: 'Open any project from the list', expected_result: 'The project opens' };
  const f = harness({ steps: [step], controls: projectList, call: () => assert.fail('no action'),
    actor: () => ({ section_blocker: { kind: 'missing_input', reason: 'Which project should be opened from the list?', evidence_ids: ['native-1'] } }),
    source: () => ({ automation_code: [goto, verify].join('\n') }) });
  const result = await f.run();
  assert.equal(result.browser_evidence.live_validation.status, 'blocked');
  assert.equal(result.browser_evidence.live_validation.kind, 'missing_input');
});

test('a source response that only asks for open choices and invented names is corrected into source, not a stop', async () => {
  const step = { id: 'open', step_order: 1, step_type: 'web', action: 'Open the sprint view', expected_result: 'The sprint view is shown' };
  const f = harness({ steps: [step], controls: projectList, parameterBindings: dates, call: name => page(verify, projectList),
    actor: () => ({ done: true }),
    source: (request, count) => count === 1 ? { input_required: { reason: 'Need a project and dates.', required_context: ['Selected project identity', 'Navigation path or entry URL'],
      required_parameters: ['t.start_date', 'p.project_name'] } }
      : (assert.match(JSON.parse(request.prompt).feedback, /not missing input/), { automation_code: [goto, verify].join('\n') }) });
  const result = await f.run();
  assert.equal(f.saved.length, 1);
  assert.equal(result.updates.length, 1);
});

test('the failed Sprint Automator run: asking which control, route and heading to use is corrected into source, never a stop', async () => {
  const step = { id: 'open', step_order: 1, step_type: 'web', action: "Open the selected project's Sprint records/list.", expected_result: 'The Sprint list is displayed' };
  const asked = { input_required: { reason: 'From the Project Overview page there is no visible navigation to the Sprint list.',
    required_context: ['Exact UI control to open the Sprint records/list (role and accessible name of the link/button to activate) from the current Project Overview context',
      'Expected target route or exact URL after navigation to the Sprint records/list, if applicable', 'Stable visible target region/heading/label that identifies the Sprint records/list'], required_parameters: [] } };
  const f = harness({ steps: [step], controls: projectList, call: () => page(verify, projectList), actor: () => ({ done: true }),
    source: (request, count) => count === 1 ? asked : (assert.match(JSON.parse(request.prompt).feedback, /yours to work out from the authored step, the browser observations/), { automation_code: [goto, verify].join('\n') }) });
  const result = await f.run();
  assert.equal(f.saved.length, 1, 'the section is authored, not abandoned');
  assert.equal(result.updates.length, 1);
});

test('only a mailbox, a one-time code, a seeded fixture or a credential is still a real dependency', async () => {
  const step = { id: 'open', step_order: 1, step_type: 'web', action: 'Open the verification link from the welcome email', expected_result: 'The account is verified' };
  const f = harness({ steps: [step], controls: projectList, call: () => page(verify, projectList), actor: () => ({ done: true }),
    source: () => ({ input_required: { reason: 'The link arrives by email.', required_context: ['Mailbox access to read the verification email message'], required_parameters: [] } }) });
  await assert.rejects(f.run(), error => {
    assert.equal(error.code, 'AUTOMATION_DEPENDENCY_MISSING');
    assert.match(error.blocked_steps[0].required_context[0], /Mailbox access/);
    return true;
  });
});

test('the policy knows what the agent reads off the page and what only a person or another system can supply', () => {
  for (const text of ['Exact UI control to open the Sprint list', 'The accessible name of the button', 'Expected route or URL after navigation', 'A stable heading that identifies the page',
    'Which tab contains the records', 'Selector for the Create dialog'])
    assert.equal(policy.isUiDiscoverable(text), true, text);
  for (const text of ['Mailbox access to read the verification email', 'A one-time code sent by SMS', 'A seeded fixture project that already exists', 'Valid credentials for the page',
    'Third-party webhook endpoint for the page', 'The tenant license key'])
    assert.equal(policy.isUiDiscoverable(text), false, text);
  assert.equal(policy.isUiDiscoverable(''), false);
});

test('the policy separates credentials, fixtures and open choices', () => {
  const targets = [{ role: 'link', name: 'Harbor Ridge' }];
  assert.equal(policy.isOpenChoiceBlocker('Which project should be opened from the list?', targets), true);
  assert.equal(policy.isOpenChoiceBlocker('Choose any date for the start field.', targets), true);
  assert.equal(policy.isOpenChoiceBlocker('The app presents a Sign In page and no credentials are provided.', targets), false);
  assert.equal(policy.isOpenChoiceBlocker('A paid account fixture must already exist.', targets), false);
  assert.equal(policy.isOpenChoiceBlocker('Which project?', [{ role: 'textbox', name: 'Password' }]), false, 'a sign-in form is always a real wall');
  assert.equal(policy.isOpenChoiceBlocker('', targets), false);
});

test('a readiness finding about inputs the Test Data step has since prepared is marked resolved for the model', async () => {
  const { projectWorkflowBrief } = require('../../backend/lib/upstream/automationUpstreamEngineer');
  const brief = JSON.stringify({ workflow_scope: { project_id: 'p' }, selected_story: { ref: 'requirement:1' }, content_provenance: { scope_owner: 'workflow_runtime' },
    case_assurance: { automation_readiness: { status: 'needs_input', summary: 'Blocked by missing concrete test data bindings for @t.start_date/@t.end_date.' } } });
  const projected = JSON.parse(projectWorkflowBrief(brief, ['t.start_date', 't.end_date', 't.other']));
  assert.deepEqual(projected.readiness_resolved_since.parameters, ['@t.start_date', '@t.end_date']);
  assert.match(projected.readiness_resolved_since.note, /Test Data step/);
  assert.equal(JSON.parse(projectWorkflowBrief(brief, [])).readiness_resolved_since, undefined);
});

// ---------------------------------------------------------------- environment credentials and the sign-in wall
const ENV_KEY = 'HELLOTEST_R_PASSWORD';
const email = 'fixture@example.test', secret = 'Synthetic fixture password';
const credentialBindings = { parameterValues: { 'r.username': email }, references: { '@r.password': ENV_KEY }, secretBindings: { [ENV_KEY]: 'r.password' }, secrets: { [ENV_KEY]: secret } };
const typeTool = { name: 'browser_type', inputSchema: { type: 'object', properties: { ref: { type: 'string' }, text: { type: 'string' } }, required: ['ref', 'text'], additionalProperties: false } };
const emailWrite = 'await page.getByLabel("Email",{exact:true}).fill(params["r.username"]);';
const passwordWrite = 'await page.getByLabel("Password",{exact:true}).fill(params["r.password"]);';
const signInClick = 'await page.getByRole("button",{name:"Sign in",exact:true}).click();';
const signedIn = '- main [ref=e1]:\n  - heading "Sprints" [ref=e2]';
const sprintStart = { id: 'open', step_order: 1, step_type: 'web', action: 'Open the sprint management interface', expected_result: 'The sprint list is visible', parameter_references: [] };

function credentialHarness({ steps = [sprintStart], bindings = credentialBindings, actor, source }) {
  const calls = [], requests = [], saved = [], events = [];
  const run = () => buildWithUpstreamPlaywright({ steps, startUrl, interactive: true, parameterBindings: bindings,
    browser: { tools: [...tools, typeTool], close: async () => {},
      call: async (name, args) => {
        calls.push({ name, args });
        if (name === 'browser_navigate') return page(goto, signIn);
        if (name === 'browser_type') return page(args.ref === 'e2' ? emailWrite : `await page.getByLabel("Password",{exact:true}).fill(process.env.${ENV_KEY});`, signIn);
        if (name === 'browser_click') return page(signInClick, signedIn);
        return page(verify, signedIn);
      } },
    complete: async request => {
      requests.push(request);
      if (request.phase === 'upstream_browser_actor') return actor(request, requests.filter(item => item.phase === 'upstream_browser_actor').length);
      if (request.phase === 'upstream_source') return source(request);
      const payload = JSON.parse(request.prompt.slice(request.prompt.indexOf('{"task":')));
      return { schema: 'hellotest.playwrightInstructionMapping.v1', steps: payload.steps.map(step => ({ step_id: step.step_id, source_sha256: step.source_sha256,
        instructions: step.operations.map(op => ({ operation_id: op.operation_id, kind: op.kind, depth: op.depth, label: 'Native operation', args: [] })) })) };
    },
    validate: inspectExecutablePlan, onSection: async update => saved.push(update), onProgress: async event => events.push(event) });
  return { run, calls, requests, saved, events };
}

test('a signed-out start with environment credentials authorizes sign-in as setup and tells the model what exists', async () => {
  const f = credentialHarness({
    actor: (request, count) => {
      const packet = JSON.parse(request.prompt);
      if (count === 1) {
        assert.equal(packet.sign_in_setup.reason.includes('Test Environment'), true);
        assert.ok(packet.private_parameter_tokens['@r.password'], 'the protected password is available as a token, never as a value');
        assert.doesNotMatch(request.prompt, new RegExp(secret));
        assert.deepEqual(packet.available_inputs.map(item => [item.name, item.kind, item.protected, item.scope]),
          [['r.password', 'environment', true, 'this section'], ['r.username', 'environment', false, 'this section']]);
        return { tool_calls: [{ name: 'browser_type', arguments: { ref: 'e2', text: '@r.username' } }, { name: 'browser_type', arguments: { ref: 'e3', text: '@r.password' } }] };
      }
      if (count === 2) return { tool: { name: 'browser_click', arguments: { ref: 'e4' } } };
      return { done: true };
    },
    source: () => ({ automation_code: [goto, emailWrite, passwordWrite, signInClick, 'await expect(page.getByRole("heading",{name:"Sprints"})).toBeVisible();'].join('\n') })
  });
  const result = await f.run();
  assert.equal(result.browser_evidence.live_validation.status, 'observed', 'the section was built live, not stopped at the wall');
  assert.deepEqual(f.calls.filter(item => item.name === 'browser_type').map(item => item.args.text), [email, ENV_KEY]);
  assert.equal(f.saved.length, 1);
  assert.match(f.saved[0].automation_code, /fill\(params\["r\.username"\]\)/);
  assert.ok(!JSON.stringify({ requests: f.requests, saved: f.saved }).includes(secret), 'the password never reaches the model or the saved source');
  assert.ok(f.events.some(event => event.phase === 'automation.agent.signin.implicit'));
});

test('a model that still reports the credentials missing is told once that the environment supplies them', async () => {
  const f = credentialHarness({
    actor: (request, count) => {
      if (count === 1) return { section_blocker: { kind: 'missing_input', reason: 'A sign-in page needs credentials, and none were provided.', evidence_ids: ['native-1'] } };
      if (count === 2) {
        assert.equal(JSON.parse(request.prompt).host_feedback.code, 'AUTOMATION_UPSTREAM_SIGN_IN_AVAILABLE');
        return { tool_calls: [{ name: 'browser_type', arguments: { ref: 'e2', text: '@r.username' } }, { name: 'browser_type', arguments: { ref: 'e3', text: '@r.password' } }] };
      }
      return count === 3 ? { tool: { name: 'browser_click', arguments: { ref: 'e4' } } } : { done: true };
    },
    source: () => ({ automation_code: [goto, emailWrite, passwordWrite, signInClick, 'await expect(page.getByRole("heading",{name:"Sprints"})).toBeVisible();'].join('\n') })
  });
  const result = await f.run();
  assert.equal(result.browser_evidence.live_validation.status, 'observed');
});

test('no sign-in authorization without configured credentials or when the case signs in itself', async () => {
  const { signInWallDecision } = require('../../backend/lib/upstream/automationInputPolicy');
  const wall = [{ role: 'textbox', name: 'Password' }];
  const first = { id: 'a', parameter_references: [] };
  assert.equal(signInWallDecision({ steps: [first], firstBrowserStep: first, bindings: credentialBindings, targets: wall }).authorize, true);
  assert.equal(signInWallDecision({ steps: [first], firstBrowserStep: first, bindings: { parameterValues: { 'r.username': 'x' } }, targets: wall }).authorize, false, 'no password configured');
  assert.equal(signInWallDecision({ steps: [first], firstBrowserStep: first, bindings: credentialBindings, targets: [{ role: 'link', name: 'Home' }] }).authorize, false, 'no wall');
  assert.equal(signInWallDecision({ steps: [first], firstBrowserStep: first, bindings: credentialBindings, targets: wall, authoredSignIn: true }).authorize, false, 'the case signs in');
  const own = { id: 'b', parameter_references: ['r.username', 'r.password'] };
  assert.equal(signInWallDecision({ steps: [own], firstBrowserStep: own, bindings: credentialBindings, targets: wall }).authorize, false, 'the case already references them');
});
