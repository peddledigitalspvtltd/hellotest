const test = require('node:test');
const assert = require('node:assert/strict');
const { createRequire } = require('node:module');
const { implementationFunctionSource } = require('../helpers/implementationSource');
const { caseBuildFailure, canRetryBuildAutomatically, preserveCommittedBuild } = require('../../backend/lib/build/automationBuildOutcome');

function builder({ build, onUpdate } = {}) {
  const updates = [], exported = {};
  const workspace = {
    createTransaction: async () => ({ id: 'activity' }),
    getTransaction: async () => ({ metadata: { output_test_case_ids: ['automation'] } }),
    updateTransaction: async (id, patch) => { await onUpdate?.(patch); updates.push(patch); return { id }; }
  };
  const local = createRequire(require.resolve('../../backend/services/aiAutomationBuilder.service'));
  const ports = {
    exports: exported, normalizeText: value => value || null, normalizeIdList: value => value,
    buildFeature: value => value, DEFAULT_BATCH_FAILURE_THRESHOLD: 3,
    selectCaseWithScope: { get: async id => ({ id, title: 'Manual journey', app_type_id: 'app', project_id: 'project' }) },
    selectStepsForCase: { all: async () => [] }, normalizeAutomationStartUrl: value => value, requiresAutomationStartUrl: () => false,
    workspaceTransactionService: workspace, updateTransaction: workspace.updateTransaction, appendEvent: async () => {}, buildCaseCore: build,
    require: name => name === './automationAuthoringAdmission.service' ? { withBuild: async (_scope, reserve) => reserve() } : local(name)
  };
  const source = ['buildAutomationForCase', 'buildAutomationBatch'].map(name => implementationFunctionSource('aiAutomationBuilder.service', name)).join('\n');
  new Function(...Object.keys(ports), source)(...Object.values(ports));
  return { ...exported, updates };
}

const blockedDraft = () => ({
  test_case_id: 'automation', source_test_case_id: 'manual', title: 'Checkout', generated_step_count: 2,
  verification_status: 'unverified', verification: { status: 'not_requested' }, build_engine: 'upstream-playwright-v1',
  live_validation: { status: 'blocked', kind: 'missing_input', reason: 'Configure the test email.', stopped_at_step_id: 'email',
    stopped_at_step_order: 2, required_parameters: ['r.email'], raw_browser_output: 'internal browser output' },
  browser_evidence: { transport: 'upstream_playwright_mcp', sections: [{ step_id: 'email', expected_result_evidence: 'blocked' }], raw: 'internal snapshot' },
  warnings: []
});

test('direct and batch outcomes durably identify saved drafts that still need review', async () => {
  for (const mode of ['single', 'batch']) {
    const fixture = builder({ build: async () => blockedDraft() });
    if (mode === 'single') await fixture.buildAutomationForCase({ test_case_id: 'manual' });
    else await fixture.buildAutomationBatch({ app_type_id: 'app', test_case_ids: ['manual'] });
    const { status, metadata } = fixture.updates.at(-1);
    assert.equal(status, 'completed');
    assert.equal(metadata.outcome_status, 'draft_needs_review');
    assert.equal(metadata.drafts_needing_review, 1);
    assert.deepEqual(metadata.retry_test_case_ids, []);
    const outcome = metadata.case_outcomes[0];
    assert.equal(outcome.source_test_case_id, 'manual');
    assert.equal(outcome.verification_status, 'unverified');
    assert.equal(outcome.live_validation.kind, 'missing_input');
    assert.equal(outcome.live_validation.stopped_at_step_id, 'email');
    assert.deepEqual(outcome.live_validation.required_parameters, ['r.email']);
    assert.equal(outcome.browser_evidence.sections[0].expected_result_evidence, 'blocked');
    assert.doesNotMatch(JSON.stringify(outcome), /internal browser output|internal snapshot/);
  }
});

test('the final activity receipt offers the complete script without embedding source or exposing a partial export', async () => {
  for (const automationStatus of ['ready', 'incomplete']) {
    const fixture = builder({ build: async () => ({ ...blockedDraft(), automation_status: automationStatus,
      artifact_id: 'script-1', automation_code: 'private generated source' }) });
    await fixture.buildAutomationBatch({ app_type_id: 'app', test_case_ids: ['manual'] });
    const [outcome] = fixture.updates.at(-1).metadata.case_outcomes;
    assert.equal(outcome.artifact_id, automationStatus === 'ready' ? 'script-1' : undefined);
    assert.doesNotMatch(JSON.stringify(outcome), /private generated source/);
  }
});

test('failure to record activity completion preserves committed source and protects against a second mutation', async () => {
  const error = Object.assign(new Error('Activity storage temporarily unavailable'), { statusCode: 503 });
  const fixture = builder({
    build: async () => ({ ...blockedDraft(), step_updates: [{ step_id: 'entry' }, { step_id: 'email' }],
      side_effects: { browser_effect_dispatched: true, browser_actions: 1 } }),
    onUpdate: async patch => { if (patch.status === 'completed') throw error; }
  });
  await assert.rejects(fixture.buildAutomationForCase({ test_case_id: 'manual' }), value => value === error);
  const { case_outcomes: [outcome], retry_test_case_ids: retry } = fixture.updates.at(-1).metadata;
  assert.equal(error.nonRetryable, true);
  assert.equal(outcome.effect_dispatched, true);
  assert.equal(outcome.status, 'incomplete');
  assert.equal(outcome.recovery_action, 'review_retained_evidence');
  assert.deepEqual(outcome.saved_step_ids, ['entry', 'email']);
  assert.deepEqual(retry, []);
});

test('confirmed saves and possible effects survive a late failure from a browser build', () => {
  const error = Object.assign(new Error('Verification connection failed'), { statusCode: 503 });
  assert.equal(canRetryBuildAutomatically(error), true);
  preserveCommittedBuild(error, { savedStepIds: ['first'], allStepIds: ['first', 'second'], result: { side_effects: { browser_effect_dispatched: true } } });
  assert.equal(canRetryBuildAutomatically(error), false);
  assert.equal(error.saved_sections, 1);
  assert.deepEqual(error.pending_step_ids, ['second']);
  assert.equal(caseBuildFailure(error).recovery_action, 'review_retained_evidence');
  assert.equal(caseBuildFailure({ outcome_unknown: true }).recovery_action, 'inspect_application');
});
