const test = require('node:test');
const assert = require('node:assert/strict');
const { createModelGovernor, compactPrompt, classify } = require('../../backend/lib/build/automationModelGovernor');
const { buildWithUpstreamPlaywright } = require('../../backend/lib/upstream/automationUpstreamEngineer');
const { inspectExecutablePlan } = require('../../backend/services/automationReadiness.service');

const codeError = (code, extra = {}) => Object.assign(new Error(code), { code, ...extra });

test('only a timeout, a size error or a truncated answer is worth a cheaper second attempt', () => {
  for (const code of ['LLM_TIMEOUT', 'LLM_CONTEXT_LIMIT', 'LLM_REQUEST_TOO_LARGE', 'AI_INPUT_BUDGET_EXCEEDED', 'AI_OUTPUT_TRUNCATED', 'DEADLINE_EXCEEDED']) assert.equal(classify(codeError(code)), 'compact', code);
  for (const code of ['LLM_AUTHENTICATION_FAILED', 'LLM_QUOTA_EXCEEDED', 'LLM_MODEL_NOT_FOUND', 'AI_PROVIDER_REFUSAL', 'AUTOMATION_BUILD_DEADLINE']) assert.equal(classify(codeError(code)), 'final', code);
  assert.equal(classify(codeError('LLM_PROVIDER_UNAVAILABLE')), 'transport', 'a provider outage keeps its own retry policy');
  assert.equal(classify(Object.assign(new Error('x'), { statusCode: 401 })), 'final');
  assert.equal(classify(Object.assign(new Error('x'), { name: 'AbortError' })), 'final');
});

test('compaction shortens evidence and repeated lists but never the section, feedback, tools or private tokens', () => {
  const page = 'line of page text\n'.repeat(2000);
  const prompt = JSON.stringify({ current_section: { id: 's', action: 'Click "Save"' }, host_feedback: { code: 'X', message: 'Do this' }, private_parameter_tokens: { '@r.password': 'HELLOTEST_R_PASSWORD' },
    available_tools: ['browser_click'], current_page_snapshot: { text: page }, recent_section_observations: [1, 2, 3, 4].map(n => ({ n, text: page })),
    completed_sections: [1, 2, 3, 4, 5, 6].map(n => ({ n })), authored_flow: Array.from({ length: 12 }, (_, n) => ({ n })),
    next_action_candidates: { guidance: 'g', ranked: Array.from({ length: 9 }, (_, n) => ({ n })) }, brief: 'story '.repeat(3000) });
  const one = JSON.parse(compactPrompt(prompt, 1)), two = JSON.parse(compactPrompt(prompt, 2));
  assert.ok(compactPrompt(prompt, 1).length < prompt.length / 3 && compactPrompt(prompt, 2).length < compactPrompt(prompt, 1).length);
  for (const result of [one, two]) {
    assert.deepEqual(result.current_section, { id: 's', action: 'Click "Save"' });
    assert.deepEqual(result.host_feedback, { code: 'X', message: 'Do this' });
    assert.deepEqual(result.private_parameter_tokens, { '@r.password': 'HELLOTEST_R_PASSWORD' });
    assert.deepEqual(result.available_tools, ['browser_click']);
    assert.match(result.context_compaction.note, /browser_find/);
  }
  assert.deepEqual([one.recent_section_observations.length, one.completed_sections.length, one.authored_flow.length, one.next_action_candidates.ranked.length], [2, 4, 7, 5]);
  assert.deepEqual([two.recent_section_observations.length, two.completed_sections.length, two.authored_flow.length, two.next_action_candidates.ranked.length], [1, 2, 5, 3]);
  assert.match(one.brief, /characters omitted/);
  assert.match(compactPrompt('plain text '.repeat(5000), 1), /characters omitted/, 'a plain prompt is clipped too');
});

test('tokens are metered per phase from every response, with cached tokens kept apart', async () => {
  const governor = createModelGovernor({ budget: 100_000 });
  const send = async (_request, record) => { record('actor', { prompt_tokens: 7444, completion_tokens: 222, total_tokens: 7666, prompt_tokens_details: { cached_tokens: 4480 } }); return 'ok'; };
  await governor.run({ request: { phase: 'actor', prompt: '{}' }, send });
  await governor.run({ request: { phase: 'source', prompt: '{}' }, send: async (_r, record) => { record('source', { prompt_tokens: 1000, completion_tokens: 500 }); return 'ok'; } });
  const usage = governor.snapshot();
  assert.deepEqual([usage.calls, usage.prompt_tokens, usage.completion_tokens, usage.cached_tokens, usage.total_tokens], [2, 8444, 722, 4480, 9166]);
  assert.deepEqual(usage.by_phase.actor, { prompt_tokens: 7444, completion_tokens: 222, cached_tokens: 4480, total_tokens: 7666, calls: 1 });
  assert.equal(usage.budget, 100_000);
});

test('past 70% of the allowance prompts are compacted before sending, and past the allowance the build stops', async () => {
  const governor = createModelGovernor({ budget: 1000 });
  governor.record('actor', { total_tokens: 800, prompt_tokens: 700, completion_tokens: 100 });
  const sent = [], events = [];
  const watched = createModelGovernor({ budget: 1000, onEvent: event => events.push(event) });
  watched.record('actor', { total_tokens: 800 });
  const big = JSON.stringify({ current_section: { id: 's' }, brief: 'x'.repeat(20_000) });
  await watched.run({ request: { phase: 'actor', prompt: big }, send: async request => { sent.push(request.prompt.length); return 'ok'; } });
  assert.ok(sent[0] < big.length / 2, 'sent compacted');
  assert.equal(events[0].kind, 'compacted');
  await watched.run({ request: { phase: 'source', prompt: big, keepContext: true }, send: async request => { sent.push(request.prompt.length); return 'ok'; } });
  assert.equal(sent[1], big.length, 'source prompts that carry code are never compacted');
  governor.record('actor', { total_tokens: 300 });
  await assert.rejects(governor.run({ request: { phase: 'actor', prompt: '{}' }, send: async () => 'never' }), error => {
    assert.equal(error.code, 'AUTOMATION_TOKEN_BUDGET_EXHAUSTED');
    assert.equal(error.token_usage.total_tokens, 1100);
    return true;
  });
});

test('a timeout earns one compacted retry with a shorter wait; a second failure, a final error or no time left do not', async () => {
  const big = JSON.stringify({ current_section: { id: 's' }, brief: 'x'.repeat(20_000) });
  const events = [], attempts = [];
  const governor = createModelGovernor({ onEvent: event => events.push(event) });
  const result = await governor.run({ request: { phase: 'actor', prompt: big, timeoutMs: 60_000 }, remaining: () => 120_000,
    send: async request => { attempts.push(request); if (attempts.length === 1) throw codeError('LLM_TIMEOUT'); return 'recovered'; } });
  assert.equal(result, 'recovered');
  assert.equal(attempts.length, 2);
  assert.ok(attempts[1].prompt.length < attempts[0].prompt.length / 3);
  assert.ok(attempts[1].timeoutMs <= 60_000 && attempts[1].timeoutMs >= 5000);
  assert.deepEqual(events.map(event => [event.kind, event.code]), [['recovered', 'LLM_TIMEOUT']]);
  assert.equal(governor.snapshot().recoveries, 1);

  let twice = 0;
  await assert.rejects(createModelGovernor().run({ request: { phase: 'actor', prompt: big }, remaining: () => 120_000, send: async () => { twice += 1; throw codeError('LLM_TIMEOUT'); } }), { code: 'LLM_TIMEOUT' });
  assert.equal(twice, 2, 'exactly one retry');
  let final = 0;
  await assert.rejects(createModelGovernor().run({ request: { phase: 'actor', prompt: big }, remaining: () => 120_000, send: async () => { final += 1; throw codeError('LLM_QUOTA_EXCEEDED'); } }), { code: 'LLM_QUOTA_EXCEEDED' });
  assert.equal(final, 1);
  let late = 0;
  await assert.rejects(createModelGovernor().run({ request: { phase: 'actor', prompt: big }, remaining: () => 5000, send: async () => { late += 1; throw codeError('LLM_TIMEOUT'); } }), { code: 'LLM_TIMEOUT' });
  assert.equal(late, 1, 'no retry when the build has almost no time left');
});

// ---------------------------------------------------------------- inside a real build
const startUrl = 'https://app.test/';
const goto = `await page.goto(${JSON.stringify(startUrl)});`;
const verify = 'await expect(page.getByRole("status")).toHaveText("Saved");';
const native = code => ({ content: [{ type: 'text', text: `### Ran Playwright code\n\`\`\`js\n${code}\n\`\`\`\n### Snapshot\n- button "Save" [ref=e1]` }] });
const tools = [{ name: 'browser_snapshot', inputSchema: { type: 'object', properties: {}, additionalProperties: false } }];

test('a build counts tokens across phases and recovers a timed-out decision with a shorter context', async () => {
  const events = [], prompts = [];
  let actors = 0;
  const result = await buildWithUpstreamPlaywright({
    steps: [{ id: 'one', step_order: 1, step_type: 'web', action: 'Look at the page', expected_result: 'Saved is visible', parameter_references: [] }],
    startUrl, interactive: true, onProgress: async event => { events.push(event); },
    browser: { tools, call: async () => native(goto), close: async () => {} },
    complete: async request => {
      request.onUsage?.({ prompt_tokens: 1000, completion_tokens: 100, total_tokens: 1100, prompt_tokens_details: { cached_tokens: 600 } });
      if (request.phase === 'upstream_browser_actor') { actors += 1; prompts.push(request.prompt); if (actors === 1) throw codeError('LLM_TIMEOUT'); return { done: true }; }
      if (request.phase === 'upstream_source') return { automation_code: `${goto}\n${verify}` };
      const payload = JSON.parse(request.prompt.slice(request.prompt.indexOf('{"task":')));
      return { schema: 'hellotest.playwrightInstructionMapping.v1', steps: payload.steps.map(step => ({ step_id: step.step_id, source_sha256: step.source_sha256,
        instructions: step.operations.map(op => ({ operation_id: op.operation_id, kind: op.kind, depth: op.depth, label: 'Native operation', args: [] })) })) };
    },
    validate: inspectExecutablePlan, onSection: async () => {}
  });
  assert.equal(actors, 2);
  assert.match(prompts[1], /context_compaction/);
  assert.doesNotMatch(prompts[0], /context_compaction/);
  assert.equal(result.token_usage.recoveries, 1);
  assert.ok(result.token_usage.calls >= 3, JSON.stringify(result.token_usage));
  assert.equal(result.token_usage.by_phase.upstream_browser_actor.total_tokens, 2200);
  assert.equal(result.token_usage.cached_tokens, result.token_usage.calls * 600);
  assert.ok(events.some(event => event.phase === 'automation.agent.model.recovery'));
  const completed = events.find(event => event.phase === 'automation.agent.section.completed');
  assert.ok(completed.details.token_usage.total_tokens > 0, 'cumulative usage is reported as each section completes');
});

test('a build that exhausts its token allowance stops with its saved sections intact', async () => {
  await assert.rejects(buildWithUpstreamPlaywright({
    steps: [{ id: 'one', step_order: 1, step_type: 'web', action: 'Look at the page', expected_result: 'Saved is visible', parameter_references: [] }],
    startUrl, interactive: true, tokenBudget: 1000,
    browser: { tools, call: async () => native(goto), close: async () => {} },
    complete: async request => { request.onUsage?.({ total_tokens: 5000 }); return { done: true }; },
    validate: inspectExecutablePlan, onSection: async () => {}
  }), error => { assert.equal(error.code, 'AUTOMATION_TOKEN_BUDGET_EXHAUSTED'); assert.equal(error.failure_stage, 'model'); return true; });
});

test('tool schemas and the repeated brief lose prose, not meaning', () => {
  const { compactToolSchema, compactToolDefinition, digestBrief } = require('../../backend/lib/build/automationPromptTrim');
  const long = 'Exact target element reference from the page snapshot, or a unique element selector. '.repeat(6);
  const tool = { name: 'browser_click', description: 'Perform click on a web page. '.repeat(40), inputSchema: { type: 'object', $schema: 'https://json-schema.org/draft/2020-12/schema', required: ['ref'],
    properties: { ref: { type: 'string', description: long }, button: { type: 'string', enum: ['left', 'right'], default: 'left', description: 'Which button.' } }, additionalProperties: false } };
  const compact = compactToolDefinition(tool);
  assert.equal(compact.name, 'browser_click');
  assert.deepEqual(compact.inputSchema.required, ['ref']);
  assert.deepEqual(compact.inputSchema.properties.button, { type: 'string', enum: ['left', 'right'], default: 'left', description: 'Which button.' });
  assert.equal(compact.inputSchema.$schema, undefined);
  assert.equal(compact.inputSchema.additionalProperties, false);
  assert.ok(compact.inputSchema.properties.ref.description.length <= 110 && compact.inputSchema.properties.ref.description.endsWith('.'));
  assert.ok(JSON.stringify(compact).length < JSON.stringify(tool).length / 3);
  assert.deepEqual(compactToolSchema(null), null);

  const brief = JSON.stringify({ workflow_scope: { project_id: 'p', sprint_id: 's' }, selected_story: { ref: 'requirement:1', story_revision: 'r1', content: { title: 'Create a sprint', display_id: 'Req_860', description: 'long '.repeat(2000) } },
    selected_case: { title: 'Create a Sprint with valid dates', steps: ['x'.repeat(5000)] }, readiness_resolved_since: { parameters: ['@t.start_date'] } });
  const digest = JSON.parse(digestBrief(brief));
  assert.deepEqual(digest.selected_story, { ref: 'requirement:1', story_revision: 'r1', title: 'Create a sprint', display_id: 'Req_860' });
  assert.deepEqual(digest.selected_case, { title: 'Create a Sprint with valid dates' });
  assert.deepEqual(digest.workflow_scope, { project_id: 'p', sprint_id: 's' });
  assert.match(digest.brief_digest, /first decision of this section/);
  assert.ok(JSON.stringify(digest).length < 800);
  assert.equal(digestBrief('plain text '.repeat(500)).length, 1600);
});

test('rarely needed tools are shown only when the section or the situation calls for them, and stay shown once revealed', () => {
  const { toolNamesForTurn } = require('../../backend/lib/build/automationPromptTrim');
  const names = ['browser_click', 'browser_type', 'browser_snapshot', 'browser_tabs', 'browser_handle_dialog', 'browser_drag', 'browser_console_messages', 'browser_network_requests', 'browser_take_screenshot'];
  const core = ['browser_click', 'browser_type', 'browser_snapshot'];
  const exposed = new Set();
  assert.deepEqual(toolNamesForTurn({ names, sectionText: 'Click Save and check the list', exposed }), core);
  assert.deepEqual(toolNamesForTurn({ names, sectionText: 'Open the report in a new tab', exposed }), [...core, 'browser_tabs']);
  assert.deepEqual(toolNamesForTurn({ names, sectionText: 'Drag the card to Done', exposed: new Set() }), [...core, 'browser_drag']);
  assert.deepEqual(toolNamesForTurn({ names, sectionText: 'Accept the confirmation dialog', exposed: new Set() }), [...core, 'browser_handle_dialog']);
  // A failed or empty observation, or a host correction, brings the diagnostics in.
  const diagnostics = ['browser_console_messages', 'browser_network_requests', 'browser_take_screenshot'];
  assert.deepEqual(toolNamesForTurn({ names, sectionText: 'Click Save', troubled: true, exposed }).filter(name => diagnostics.includes(name)), diagnostics);
  assert.deepEqual(toolNamesForTurn({ names, sectionText: 'Click Save', exposed }).filter(name => diagnostics.includes(name)), diagnostics, 'once revealed in a section they stay, so the prefix is stable');
  assert.deepEqual(toolNamesForTurn({ names, sectionText: 'Verify the page loading error is gone', exposed: new Set() }).filter(name => diagnostics.includes(name)), diagnostics);
  assert.deepEqual(toolNamesForTurn({ names, sectionText: 'Click Save', exposed: new Set() }), core, 'a fresh section starts small again');
});
