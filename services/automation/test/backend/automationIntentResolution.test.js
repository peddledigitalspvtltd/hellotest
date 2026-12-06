const test = require('node:test');
const assert = require('node:assert/strict');
const resolution = require('../../backend/lib/upstream/automationIntentResolution');
const { buildWithUpstreamPlaywright } = require('../../backend/lib/upstream/automationUpstreamEngineer');
const { inspectExecutablePlan } = require('../../backend/services/automationReadiness.service');

const startUrl = 'https://app.test/';
const goto = `await page.goto(${JSON.stringify(startUrl)});`;
const verify = 'await expect(page.getByRole("status")).toHaveText("Saved");';
const click = name => `await page.getByRole("button",{name:${JSON.stringify(name)},exact:true}).click();`;
const page = (code, controls) => ({ content: [{ type: 'text', text: `### Ran Playwright code\n\`\`\`js\n${code}\n\`\`\`\n### Snapshot\n${controls}` }] });
const tools = [
  { name: 'browser_click', inputSchema: { type: 'object', properties: { ref: { type: 'string' } }, required: ['ref'], additionalProperties: false } },
  { name: 'browser_verify_text_visible', inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'], additionalProperties: false } },
  { name: 'browser_snapshot', inputSchema: { type: 'object', properties: {}, additionalProperties: false } }
];
const rolesPage = '- main [ref=e1]:\n  - button "Create role" [ref=e4]\n  - button "Delete role" [ref=e5]\n  - searchbox "Search roles" [ref=e6]';

function harness({ steps, actor, intent, call, source, brief, intentResolution = { maxCalls: 6 }, onProgress, startPage = rolesPage, browserTools = tools }) {
  const calls = [], requests = [], saved = [], events = [];
  let actors = 0, intents = 0;
  const run = () => buildWithUpstreamPlaywright({
    steps, startUrl, interactive: true, intentResolution, brief,
    browser: { tools: browserTools, call: async (name, args) => { calls.push({ name, args }); return name === 'browser_navigate' ? page(goto, startPage) : call(name, args); }, close: async () => {} },
    complete: async request => {
      requests.push(request);
      if (request.phase === 'upstream_browser_actor') return actor(request, ++actors);
      if (request.phase === 'upstream_intent_resolution') return intent(JSON.parse(request.prompt), ++intents);
      if (request.phase === 'upstream_source') return { automation_code: source };
      const payload = JSON.parse(request.prompt.slice(request.prompt.indexOf('{"task":')));
      return { schema: 'hellotest.playwrightInstructionMapping.v1', steps: payload.steps.map(step => ({ step_id: step.step_id, source_sha256: step.source_sha256,
        instructions: step.operations.map(op => ({ operation_id: op.operation_id, kind: op.kind, depth: op.depth, label: 'Native operation', args: [] })) })) };
    },
    validate: inspectExecutablePlan, onSection: async update => saved.push(update), onProgress: async event => { events.push(event); await onProgress?.(event); }
  });
  return { run, calls, requests, saved, events, get actors() { return actors; }, get intents() { return intents; } };
}
const section = { id: 'create', step_order: 1, step_type: 'web', action: 'Initiate creation of a new role', expected_result: 'Saved is visible' };
const mismatch = { section_blocker: { kind: 'application_blocker', reason: 'There is no Initiate control on the page, only Create role.', evidence_ids: ['native-1'] } };

// ---------------------------------------------------------------- host-side admission

const roleTargets = [
  { ref: 'e4', role: 'button', name: 'Create role' }, { ref: 'e5', role: 'button', name: 'Delete role' },
  { ref: 'e16', role: 'textbox', name: 'Email' }, { ref: 'e17', role: 'textbox', name: 'Password' }
];

test('host candidates pair an authored label with the observed control of the same purpose and never an opposite', () => {
  const found = resolution.unmatchedLabels({ action: 'Sign in with the Username', expected_result: '' }, [], roleTargets);
  assert.deepEqual(found.map(item => [item.authored_label, item.host_candidates.map(candidate => candidate.name)]), [['username', ['Email']]]);
  assert.deepEqual(resolution.candidatesFor('Delete role', roleTargets).map(candidate => candidate.name), []);
  assert.deepEqual(resolution.candidatesFor('Create', roleTargets).map(candidate => candidate.name), ['Create role']);
  assert.equal(resolution.opposes('Create role', 'Delete role'), true);
});

test('an exact observed control means nothing to reconcile', () => {
  assert.deepEqual(resolution.unmatchedLabels({ action: 'Click "Create role"', expected_result: '' }, [], roleTargets), []);
});

test('coarse intent is recognised only when several UI actions are bundled or no control is named', () => {
  assert.equal(resolution.isCoarseIntent({ action: 'On the role form, enter Name="Audit Reviewer" and select the ability "view Stories"' }), true);
  assert.equal(resolution.isCoarseIntent({ action: 'Complete the checkout form' }), true);
  assert.equal(resolution.isCoarseIntent({ action: 'Save the new role' }), false);
  assert.equal(resolution.isCoarseIntent({ action: 'Click "Save"' }), false);
});

test('the model answer is admitted only when every claim is host-verifiable', () => {
  const step = { action: 'Enter the Username and Password', expected_result: 'The Username field shows the value' };
  const admit = raw => resolution.normalizeResolution(raw, { step, targets: roleTargets });
  const good = admit({ resolution: 'use_equivalent', equivalents: [{ authored_label: 'Username', ref: 'e16', confidence: 'high', rationale: 'Sign-in identity field.' }], summary: 'ok' });
  assert.equal(good.resolution, 'use_equivalent');
  assert.deepEqual(good.equivalents.map(item => [item.authored_label, item.name, item.confidence]), [['Username', 'Email', 'high']]);
  // A control that is not on the page, wording that is not in the step, an opposite meaning and a destructive target all fall away.
  for (const equivalent of [
    { authored_label: 'Username', ref: 'e99', confidence: 'high' },
    { authored_label: 'Nickname', ref: 'e16', confidence: 'high' },
    { authored_label: 'Create', ref: 'e5', confidence: 'high' }
  ]) {
    const text = { action: 'Create a role and enter the Username', expected_result: '' };
    const refused = resolution.normalizeResolution({ resolution: 'use_equivalent', equivalents: [equivalent] }, { step: text, targets: roleTargets });
    assert.notEqual(refused.resolution, 'use_equivalent');
    assert.deepEqual(refused.equivalents, []);
  }
  // A guess is never a silent substitution and never a question for a person: it becomes a route to try.
  const guess = admit({ resolution: 'use_equivalent', equivalents: [{ authored_label: 'Username', ref: 'e4', confidence: 'low' }] });
  assert.equal(guess.resolution, 'explore');
  assert.deepEqual(guess.equivalents, []);
  assert.deepEqual(guess.alternatives.map(item => [item.rank, item.name, item.source]), [[1, 'Create role', 'model']]);
  // The old vocabulary still works: options that name observed controls become ranked routes, and the model's own ranking comes first.
  const asked = admit({ resolution: 'ask_user', questions: [{ question: 'Which?', options: [{ label: 'Create role', value: 'e4' }, { label: 'Delete', value: 'e5' }, { label: 'Other', value: 'other' }] }] });
  assert.equal(asked.resolution, 'explore');
  assert.deepEqual(asked.alternatives.map(item => item.name), ['Create role'], 'a destructive control and an unobserved value are never routes');
  assert.deepEqual(asked.questions, [], 'nothing is left for a person to answer');
  const ranked = admit({ resolution: 'explore', alternatives: [{ ref: 'e4', action: 'open', rationale: 'Starts creation.' }] });
  assert.equal(ranked.alternatives.length, 1);
  // With nothing on the page to try, the section reports a plain blocker (still no question).
  assert.equal(admit({ resolution: 'ask_user' }).resolution, 'blocked');
  assert.equal(admit({ resolution: 'decompose', substeps: [] }).resolution, 'proceed');
  assert.equal(admit({ resolution: 'teleport' }), null);
  assert.deepEqual(admit({ resolution: 'decompose', substeps: ['Open https://evil.test', 'Click Create role'] }).substeps, ['Click Create role']);
});

test('verified equivalents become the authored target without losing the original wording', () => {
  const [rewritten, untouched] = resolution.applyEquivalents([
    { id: 'action-1', action: 'click', target: 'Initiate', tool: 'browser_click', exact_name: false },
    { id: 'action-2', action: 'click', target: 'Save', tool: 'browser_click', exact_name: true }
  ], [{ authored_label: 'initiate', name: 'Create role', role: 'button' }]);
  assert.deepEqual([rewritten.target, rewritten.authored_target, rewritten.exact_name, rewritten.observed_role], ['Create role', 'Initiate', true, 'button']);
  assert.equal(untouched.target, 'Save');
});

test('proactive planning and fidelity review cannot starve the reconcile calls that rescue a stuck section', async () => {
  let attempts = 0;
  const resolver = resolution.createIntentResolver({ maxCalls: 6, parse: value => value, complete: async () => { attempts += 1; return { resolution: 'proceed', verdict: 'faithful' }; } });
  const plan = { mode: 'plan', step: { action: 'Create a role', expected_result: '' }, targets: roleTargets, requirements: [], flow: [] };
  for (let index = 0; index < 5; index++) await resolver.resolve(plan);
  for (let index = 0; index < 5; index++) await resolver.reviewFidelity({ step: plan.step, performed: [], checks: [] });
  assert.equal(attempts, 3 + 2, 'plan is capped at half the budget and fidelity at a third');
  assert.ok(await resolver.resolve({ ...plan, mode: 'reconcile', discrepancy: 'blocked' }), 'a reconcile call is still available');
  assert.equal(resolver.remaining, 0);
});

test('a control name carrying private text is redacted for display while the host still matches the real name', () => {
  const targets = [{ ref: 'e7', role: 'button', name: 'Create role for SECRET-TOKEN' }];
  const redact = value => String(value).replace('SECRET-TOKEN', '[redacted]');
  const admitted = resolution.normalizeResolution({ resolution: 'use_equivalent', equivalents: [{ authored_label: 'Initiate', ref: 'e7', confidence: 'high' }] },
    { step: { action: 'Initiate creation', expected_result: '' }, targets, redact });
  assert.equal(admitted.equivalents[0].name, 'Create role for [redacted]');
  const [requirement] = resolution.applyEquivalents([{ id: 'a', target: 'Initiate', exact_name: false }], admitted.equivalents);
  assert.equal(requirement.target, 'Create role for SECRET-TOKEN');
});

test('the per-build budget caps model calls and a transient model failure degrades to no decision', async () => {
  let attempts = 0;
  const resolver = resolution.createIntentResolver({ maxCalls: 2, parse: value => value, complete: async () => { attempts += 1; if (attempts === 1) throw new Error('provider hiccup'); return { resolution: 'proceed' }; } });
  const input = { mode: 'reconcile', step: { action: 'Create a role', expected_result: '' }, targets: roleTargets, requirements: [], flow: [] };
  assert.equal(await resolver.resolve(input), null);
  assert.equal((await resolver.resolve(input)).resolution, 'proceed');
  assert.equal(await resolver.resolve(input), null);
  assert.equal(attempts, 2);
  const aborting = resolution.createIntentResolver({ maxCalls: 2, parse: value => value, complete: async () => { throw Object.assign(new Error('deadline'), { code: 'AUTOMATION_BUILD_DEADLINE' }); } });
  await assert.rejects(() => aborting.resolve(input), { code: 'AUTOMATION_BUILD_DEADLINE' });
});

// ---------------------------------------------------------------- engine behaviour

test('a section blocker that only reflects different wording continues with the observed equivalent control', async () => {
  const f = harness({
    steps: [section],
    actor: (request, count) => {
      const packet = JSON.parse(request.prompt);
      if (count === 1) return mismatch;
      if (count === 2) assert.equal(packet.host_feedback.code, 'AUTOMATION_UPSTREAM_INTENT_EQUIVALENT');
      assert.deepEqual(packet.intent_resolution.host_verified_equivalents, [{ authored_label: 'initiate', observed_control: 'Create role', role: 'button', confidence: 'high' }]);
      if (count === 2) return { tool: { name: 'browser_click', arguments: { ref: 'e4' } } };
      return { done: true };
    },
    intent: (packet, count) => {
      assert.equal(packet.mode, count === 1 ? 'plan' : 'reconcile');
      assert.equal(packet.authored_labels_without_exact_match[0].host_candidates[0].name, 'Create role');
      assert.ok(packet.observed_controls.some(control => control.ref === 'e4'));
      if (packet.mode === 'plan') return { resolution: 'proceed', summary: 'Nothing to change yet.' };
      return { resolution: 'use_equivalent', equivalents: [{ authored_label: 'initiate', ref: 'e4', confidence: 'high', rationale: 'Create role starts creation.' }], summary: 'Create role starts creation.' };
    },
    call: name => name === 'browser_click' ? page(click('Create role'), '- status "Saved" [ref=e9]') : page(verify, rolesPage),
    source: [goto, click('Create role'), verify].join('\n')
  });
  const result = await f.run();
  assert.equal(result.browser_evidence.live_validation.status, 'observed');
  assert.deepEqual(f.calls.filter(item => item.name === 'browser_click').map(item => item.args.ref), ['e4']);
  assert.equal(f.saved.length, 1);
  const entry = result.intent_review.find(item => item.resolution === 'use_equivalent');
  assert.equal(entry.equivalents[0].name, 'Create role');
  assert.match(result.warnings.join('\n'), /Section 1: "initiate" was matched to the observed button "Create role" \(high confidence\)/);
  assert.ok(f.events.some(event => event.phase === 'automation.agent.intent.resolved' && event.details.resolution === 'use_equivalent'));
});

test('an ambiguous mismatch is explored through the ranked route instead of asking a person', async () => {
  const f = harness({
    steps: [section],
    actor: (request, count) => {
      const packet = JSON.parse(request.prompt);
      if (count === 1) return mismatch;
      if (count === 2) {
        assert.equal(packet.host_feedback.code, 'AUTOMATION_UPSTREAM_ROUTE_ALTERNATIVE');
        assert.deepEqual([packet.host_feedback.route.attempt, packet.host_feedback.route.of, packet.host_feedback.route.name], [1, 3, 'Create role']);
        return { tool: { name: 'browser_click', arguments: { ref: 'e4' } } };
      }
      return { done: true };
    },
    intent: packet => packet.mode === 'plan' ? { resolution: 'proceed' } : {
      resolution: 'ask_user', summary: 'Two controls could start creation.',
      questions: [{ question: 'Should "Initiate creation" use Create role or Search roles?', options: [{ label: 'Create role', value: 'e4' }, { label: 'Search roles', value: 'e6' }] }]
    },
    call: name => name === 'browser_click' ? page(click('Create role'), '- status "Saved" [ref=e9]') : page(verify, rolesPage),
    source: [goto, click('Create role'), verify].join('\n')
  });
  const result = await f.run();
  assert.equal(result.browser_evidence.live_validation.status, 'observed', 'the route worked, so the section is verified rather than blocked');
  assert.deepEqual(f.calls.filter(item => item.name === 'browser_click').map(item => item.args.ref), ['e4']);
  assert.ok(f.events.some(event => event.phase === 'automation.agent.route.exploring' && event.details.route_attempt === 1));
  assert.match(result.warnings.join('\n'), /Exploring 1 ranked route: 1\. (?:open|expand) "Create role"/);
});

const navPage = '- navigation "Main" [ref=e1]:\n  - button "Product Management" [expanded=false] [ref=e2]\n  - button "Test Plan" [expanded=false] [ref=e3]\n'
  + '  - button "Settings" [expanded=false] [ref=e4]\n  - link "Sign out" [ref=e5]\n  - button "Delete project" [ref=e6]';
const sprintSection = { id: 'sprints', step_order: 1, step_type: 'web', action: "Open the selected project's Sprint list", expected_result: 'The Sprint list is displayed' };
const noSprint = { section_blocker: { kind: 'application_blocker', reason: 'There is no Sprint control on the page.', evidence_ids: ['native-1'] } };

test('when the next control is not on the page the agent opens the best ranked navigation groups and finds it', async () => {
  const sprintsPage = '- navigation "Main" [ref=e1]:\n  - link "Sprints" [ref=e9]\n  - link "Releases" [ref=e10]';
  let revealed = false;
  const f = harness({
    steps: [sprintSection], startPage: navPage,
    actor: (request, count) => {
      const packet = JSON.parse(request.prompt);
      if (count === 1) return noSprint;
      if (count === 2) { assert.equal(packet.host_feedback.route.name, 'Product Management'); return { tool: { name: 'browser_click', arguments: { ref: 'e2' } } }; }
      if (count === 3) return noSprint;
      if (count === 4) {
        assert.equal(packet.host_feedback.route.name, 'Test Plan', 'the route that revealed nothing is never offered again');
        assert.deepEqual(packet.host_feedback.tried_routes.map(item => item.name), ['Product Management']);
        return { tool: { name: 'browser_click', arguments: { ref: 'e3' } } };
      }
      return count === 5 ? { tool: { name: 'browser_click', arguments: { ref: 'e9' } } } : { done: true };
    },
    intent: packet => packet.mode === 'plan' ? { resolution: 'proceed' } : { resolution: 'explore', alternatives: [] },
    call: (name, args) => {
      if (name !== 'browser_click') return page(verify, revealed ? sprintsPage : navPage);
      if (args.ref === 'e3') { revealed = true; return page(click('Test Plan'), sprintsPage); }
      if (args.ref === 'e9') return page(click('Sprints'), '- heading "Sprint list" [ref=e20]\n  - status "Saved" [ref=e21]');
      return page(click('Product Management'), `${navPage}\n  - link "Backlog" [ref=e7]`);
    },
    source: [goto, click('Product Management'), click('Test Plan'), click('Sprints'), verify].join('\n')
  });
  const result = await f.run();
  assert.notEqual(result.browser_evidence.live_validation.status, 'blocked', JSON.stringify(result.browser_evidence.live_validation));
  assert.deepEqual(f.calls.filter(item => item.name === 'browser_click').map(item => item.args.ref), ['e2', 'e3', 'e9']);
  const attempts = f.events.filter(event => event.phase === 'automation.agent.route.exploring').map(event => event.details.route_attempt);
  assert.deepEqual(attempts, [1, 2]);
});

test('after three routes with nothing found the draft is kept and saved with what was tried, and nobody is asked anything', async () => {
  const f = harness({
    steps: [sprintSection], startPage: navPage,
    actor: request => {
      const packet = JSON.parse(request.prompt);
      return packet.host_feedback?.code === 'AUTOMATION_UPSTREAM_ROUTE_ALTERNATIVE'
        ? { tool: { name: 'browser_click', arguments: { ref: packet.host_feedback.route.ref } } } : noSprint;
    },
    intent: packet => packet.mode === 'plan' ? { resolution: 'proceed' } : { resolution: 'blocked', summary: 'Nothing matches.' },
    call: (name, args) => name === 'browser_click' ? page(click({ e2: 'Product Management', e3: 'Test Plan', e4: 'Settings' }[args.ref]), navPage) : page(verify, navPage),
    source: [goto, click('Product Management'), click('Test Plan'), click('Settings'), verify].join('\n')
  });
  const result = await f.run();
  const blocker = result.browser_evidence.live_validation;
  assert.equal(blocker.status, 'blocked');
  assert.equal(blocker.needs_decision, undefined);
  assert.equal(blocker.questions, undefined);
  assert.deepEqual(blocker.explored_routes.map(item => item.name), ['Product Management', 'Test Plan', 'Settings']);
  assert.match(blocker.reason, /Tried 3 alternative routes/);
  assert.ok(!blocker.explored_routes.some(item => /Sign out|Delete/.test(item.name)));
  assert.equal(f.saved.length, 1, 'the section is still authored as an unverified draft');
});

const typeTool = { name: 'browser_type', inputSchema: { type: 'object', properties: { ref: { type: 'string' }, text: { type: 'string' } }, required: ['ref', 'text'], additionalProperties: false } };
const fill = (name, value) => `await page.getByRole("textbox",{name:${JSON.stringify(name)},exact:true}).fill(${JSON.stringify(value)});`;
const disabledDialog = '- dialog "Create sprint" [ref=e2]:\n  - textbox "Sprint name" [required] [ref=e3]\n  - textbox "Start date" [ref=e4]: 2026-12-01\n  - textbox "End date" [ref=e5]: 2026-12-14\n'
  + '  - textbox "Goal" [ref=e6]\n  - textbox "Password" [ref=e7]\n  - button "Create sprint" [disabled] [ref=e9]';
const createSprint = { id: 'create-sprint', step_order: 1, step_type: 'web', action: 'Submit the new sprint', expected_result: 'Saved is visible' };
const disabledBlocker = { section_blocker: { kind: 'application_blocker', reason: 'The Create sprint button is disabled; the form appears to require additional input beyond the authored fields.', evidence_ids: ['native-1'] } };

test('a disabled submit control sends the agent to fill the empty required fields instead of reporting more input is needed', async () => {
  let named = false;
  const f = harness({
    steps: [createSprint], startPage: disabledDialog, browserTools: [...tools, typeTool],
    actor: (request, count) => {
      const packet = JSON.parse(request.prompt);
      if (count === 1) return disabledBlocker;
      if (count === 2) {
        assert.equal(packet.host_feedback.code, 'AUTOMATION_UPSTREAM_COMPLETE_FORM');
        assert.deepEqual(packet.host_feedback.form.unfilled_fields.map(item => [item.rank, item.name, item.required]), [[1, 'Sprint name', true], [2, 'Goal', false]],
          'filled fields, credential-like fields and anything outside the dialog are never listed');
        assert.deepEqual(packet.host_feedback.form.disabled_controls, ['Create sprint']);
        return { tool: { name: 'browser_type', arguments: { ref: 'e3', text: 'Sprint Alpha' } } };
      }
      return count === 3 ? { tool: { name: 'browser_click', arguments: { ref: 'e9' } } } : { done: true };
    },
    intent: () => ({ resolution: 'proceed' }),
    call: (name, args) => {
      if (name === 'browser_type') { named = true; return page(fill('Sprint name', 'Sprint Alpha'), disabledDialog.replace('[required] [ref=e3]', '[required] [ref=e3]: Sprint Alpha').replace('[disabled] ', '')); }
      if (name === 'browser_click') return page(click('Create sprint'), '- status "Saved" [ref=e30]');
      return page(verify, named ? '- status "Saved" [ref=e30]' : disabledDialog);
    },
    source: [goto, fill('Sprint name', 'Sprint Alpha'), click('Create sprint'), verify].join('\n')
  });
  const result = await f.run();
  assert.notEqual(result.browser_evidence.live_validation.status, 'blocked', JSON.stringify(result.browser_evidence.live_validation));
  assert.deepEqual(f.calls.filter(item => item.name === 'browser_type').map(item => item.args.ref), ['e3']);
  assert.ok(f.events.some(event => event.phase === 'automation.agent.form.completing' && event.details.field_count === 2));
});

test('when filling the form does not enable the control the draft is kept with the fields that were tried', async () => {
  const f = harness({
    steps: [createSprint], startPage: disabledDialog, browserTools: [...tools, typeTool],
    actor: request => {
      const packet = JSON.parse(request.prompt);
      return packet.host_feedback?.code === 'AUTOMATION_UPSTREAM_COMPLETE_FORM'
        ? { tool: { name: 'browser_type', arguments: { ref: 'e3', text: 'Sprint Alpha' } } } : disabledBlocker;
    },
    intent: () => ({ resolution: 'blocked' }),
    call: name => name === 'browser_type' ? page(fill('Sprint name', 'Sprint Alpha'), disabledDialog) : page(verify, disabledDialog),
    source: [goto, fill('Sprint name', 'Sprint Alpha'), fill('Sprint name', 'Sprint Alpha'), verify].join('\n')
  });
  const result = await f.run();
  const blocker = result.browser_evidence.live_validation;
  assert.equal(blocker.status, 'blocked');
  assert.deepEqual(blocker.completed_form_fields, ['Sprint name', 'Goal', 'Sprint name', 'Goal']);
  assert.match(blocker.reason, /Tried filling "Sprint name", "Goal"/);
  assert.equal(blocker.needs_decision, undefined);
  assert.equal(f.saved.length, 1);
});

test('a model-asserted blocker without a failed check degrades to an unverified draft instead of failing the case', async () => {
  const invalid = { section_blocker: { kind: 'outcome_mismatch', reason: 'The page has Email, not Username.', evidence_ids: ['native-1'] } };
  for (const intentResolution of [null, { maxCalls: 4 }]) {
    const f = harness({ steps: [section], intentResolution, actor: () => invalid, intent: () => ({ resolution: 'blocked', summary: 'No equivalent.' }),
      call: () => page(verify, rolesPage), source: [goto, verify].join('\n') });
    const result = await f.run();
    assert.equal(result.browser_evidence.live_validation.status, 'blocked');
    assert.equal(result.browser_evidence.live_validation.model_asserted, true);
    assert.equal(result.browser_evidence.live_validation.kind, 'application_blocker');
    assert.equal(f.saved.length, 1, 'the section is still authored as a draft that keeps the original expectation');
  }
});

test('a coarse step is planned into granular likely steps that guide the actor and reach the reviewer', async () => {
  const bundled = { ...section, action: 'Click "Create role" and then choose the ability "View Stories"', expected_result: 'Saved is visible' };
  const f = harness({
    steps: [bundled],
    actor: (request, count) => {
      const packet = JSON.parse(request.prompt);
      assert.deepEqual(packet.intent_resolution.likely_steps, ['Open the create role form', 'Tick the View Stories ability']);
      return count === 1 ? { tool: { name: 'browser_click', arguments: { ref: 'e4' } } } : { done: true };
    },
    intent: packet => {
      if (!packet.mode) return { verdict: 'faithful', gaps: [] };
      assert.equal(packet.mode, 'plan');
      return { resolution: 'decompose', substeps: ['Open the create role form', 'Tick the View Stories ability'], summary: 'Two UI actions.' };
    },
    call: name => name === 'browser_click' ? page(click('Create role'), '- status "Saved" [ref=e9]') : page(verify, rolesPage),
    source: [goto, click('Create role'), verify].join('\n')
  });
  const result = await f.run();
  assert.equal(f.intents, 2, 'one plan and one fidelity review');
  assert.match(result.warnings.join('\n'), /Performed as granular steps: Open the create role form → Tick the View Stories ability\./);
});

test('a skipped authored action earns exactly one correction, then the section completes', async () => {
  const bundled = { ...section, action: 'Open the create form and then tick the delete ability', expected_result: 'Saved is visible' };
  let reviews = 0;
  const f = harness({
    steps: [bundled],
    actor: (request, count) => {
      const packet = JSON.parse(request.prompt);
      if (count === 1) return { tool: { name: 'browser_click', arguments: { ref: 'e4' } } };
      if (count === 2) return { done: true };
      if (count === 3) assert.equal(packet.host_feedback.code, 'AUTOMATION_UPSTREAM_INTENT_GAP');
      return count === 3 ? { tool: { name: 'browser_click', arguments: { ref: 'e5' } } } : { done: true };
    },
    intent: packet => {
      if (packet.mode === 'plan') return { resolution: 'proceed' };
      reviews += 1;
      return { verdict: 'gaps', gaps: [{ kind: 'authored_action_not_performed', detail: 'Ticking the delete ability has no matching action.' }] };
    },
    call: (name, args) => args?.ref === 'e5' ? page(click('Delete role'), '- status "Saved" [ref=e9]') : name === 'browser_click' ? page(click('Create role'), rolesPage)
      : { content: [{ type: 'text', text: `### Snapshot\n${rolesPage}` }] },
    source: [goto, click('Create role'), click('Delete role'), verify].join('\n')
  });
  const result = await f.run();
  assert.ok(reviews >= 1);
  assert.deepEqual(f.calls.filter(item => item.name === 'browser_click').map(item => item.args.ref), ['e4', 'e5']);
  assert.match(result.warnings.join('\n'), /Review the performed actions: Ticking the delete ability has no matching action\./);
});

test('the owner\'s answer to an earlier question reaches the next build as guidance for the model decision', async () => {
  const f = harness({
    steps: [section], brief: 'Section 1: Which control starts creation? Answer: Create role.',
    actor: (request, count) => count === 1 ? mismatch : count === 2 ? { tool: { name: 'browser_click', arguments: { ref: 'e4' } } } : { done: true },
    intent: packet => {
      if (packet.mode === 'plan') return { resolution: 'proceed' };
      assert.match(packet.case_guidance, /Answer: Create role\./);
      assert.ok(packet.rules.some(rule => /case_guidance is the case owner/.test(rule)));
      return { resolution: 'use_equivalent', equivalents: [{ authored_label: 'initiate', ref: 'e4', confidence: 'high', rationale: 'Answered by the owner.' }] };
    },
    call: name => name === 'browser_click' ? page(click('Create role'), '- status "Saved" [ref=e9]') : page(verify, rolesPage),
    source: [goto, click('Create role'), verify].join('\n')
  });
  const result = await f.run();
  assert.equal(result.browser_evidence.live_validation.status, 'observed');
  assert.equal(result.intent_review.find(item => item.resolution === 'use_equivalent').equivalents[0].confidence, 'high');
});

test('without the opt-in the engine never makes an intent call', async () => {
  const f = harness({ steps: [section], intentResolution: null, actor: (_request, count) => count === 1 ? { tool: { name: 'browser_click', arguments: { ref: 'e4' } } } : { done: true },
    intent: () => assert.fail('No intent resolution without opt-in.'), call: name => name === 'browser_click' ? page(click('Create role'), '- status "Saved" [ref=e9]') : page(verify, rolesPage),
    source: [goto, click('Create role'), verify].join('\n') });
  const result = await f.run();
  assert.deepEqual(result.intent_review, []);
  assert.equal(f.intents, 0);
});
