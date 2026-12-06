const test = require('node:test');
const assert = require('node:assert/strict');
const { publicIntentReview, caseBuildSuccess } = require('../../backend/lib/build/automationBuildOutcome');

test('the reviewer projection keeps only bounded, plain facts about the agent decisions', () => {
  const long = 'x'.repeat(900);
  const review = publicIntentReview([
    { step_id: 'step-1', step_order: 1, mode: 'reconcile', resolution: 'use_equivalent', ref: 'e16', secret: 'never',
      equivalents: [{ authored_label: 'Username', name: 'Email', role: 'textbox', confidence: 'high', rationale: long, ref: 'e16' }], summary: long },
    { step_order: 2, mode: 'plan', resolution: 'proceed' },
    { step_order: 3, mode: 'plan', resolution: 'teleport' },
    { step_order: 4, mode: 'reconcile', resolution: 'ask_user',
      questions: [{ id: 'q1', question: 'Which?', options: [{ label: 'A', value: 'e1' }, { label: '', value: 'x' }] }, { id: 'q2', question: '' }] },
    { step_order: 5, mode: 'fidelity', resolution: 'fidelity', gaps: [{ kind: 'wrong_control', detail: 'A group was used.' }, { kind: '', detail: 'dropped' }] }
  ]);
  assert.deepEqual(review.map(item => item.resolution), ['use_equivalent', 'ask_user', 'fidelity']);
  assert.equal(review[0].equivalents[0].rationale.length, 240);
  assert.equal(review[0].summary.length, 400);
  assert.equal(Object.hasOwn(review[0], 'secret'), false);
  assert.equal(Object.hasOwn(review[0].equivalents[0], 'ref'), false);
  assert.deepEqual(review[1].questions, [{ id: 'q1', question: 'Which?', options: [{ label: 'A', value: 'e1' }] }]);
  assert.deepEqual(review[2].gaps, [{ kind: 'wrong_control', detail: 'A group was used.' }]);
  assert.deepEqual(publicIntentReview(undefined), []);
});

test('a successful case outcome carries the decisions and the question behind a blocked section', () => {
  const outcome = caseBuildSuccess({
    test_case_id: 'case-1', title: 'Create role', generated_step_count: 2, completion_attempts: 1, verification_status: 'unverified',
    live_validation: { status: 'blocked', kind: 'application_blocker', reason: 'Which control?', needs_decision: true, model_asserted: true,
      questions: [{ id: 'q1', question: 'Which control starts creation?', options: [{ label: 'Create role', value: 'e4' }] }] },
    intent_review: [{ step_order: 1, mode: 'reconcile', resolution: 'ask_user', questions: [{ id: 'q1', question: 'Which control starts creation?', options: [] }] }]
  }, 10);
  assert.equal(outcome.outcome_status, 'draft_needs_review');
  assert.equal(outcome.live_validation.needs_decision, true);
  assert.equal(outcome.live_validation.model_asserted, true);
  assert.equal(outcome.live_validation.questions[0].options[0].label, 'Create role');
  assert.equal(outcome.intent_review[0].resolution, 'ask_user');
  assert.equal(Object.hasOwn(caseBuildSuccess({ test_case_id: 'c', title: 't' }, 1), 'intent_review'), false);
});

test('a blocked section reports the routes it tried and the form fields it filled, as plain bounded text', () => {
  const outcome = caseBuildSuccess({
    test_case_id: 'case-1', title: 'Create sprint', generated_step_count: 2, completion_attempts: 1, verification_status: 'unverified',
    live_validation: { status: 'blocked', kind: 'application_blocker', reason: 'No Sprint control. Tried 2 alternative routes.',
      explored_routes: [{ rank: 1, role: 'button', name: 'Product Management', action: 'expand', ref: 'e2' }, { rank: 2, name: 'Test Plan', action: 'teleport' }, { name: '' }],
      completed_form_fields: ['Sprint name', 42, 'x'.repeat(200)] },
    intent_review: [{ step_order: 1, mode: 'reconcile', resolution: 'explore', alternatives: [{ rank: 1, role: 'button', name: 'Product Management', action: 'expand', rationale: 'Collapsed group.', ref: 'e2' }] }]
  }, 10);
  assert.deepEqual(outcome.live_validation.explored_routes, [{ rank: 1, role: 'button', name: 'Product Management', action: 'expand' }, { rank: 2, role: '', name: 'Test Plan', action: 'open' }]);
  assert.deepEqual(outcome.live_validation.completed_form_fields.map(name => name.length), [11, 80]);
  assert.deepEqual(outcome.intent_review[0].alternatives, [{ rank: 1, role: 'button', name: 'Product Management', action: 'expand', rationale: 'Collapsed group.' }]);
  assert.equal(JSON.stringify(outcome).includes('"ref"'), false);
});

test('a case outcome reports what the build cost the model as counts only', () => {
  const { publicTokenUsage } = require('../../backend/lib/build/automationBuildOutcome');
  const usage = publicTokenUsage({ calls: 9, prompt_tokens: 61_000, completion_tokens: 4200, cached_tokens: 30_000, total_tokens: 65_200, budget: 1_200_000, used_ratio: 0.05433,
    compactions: 1, recoveries: 1, by_phase: { actor: { total_tokens: 1 } }, secret: 'never', prompt: 'never' });
  assert.deepEqual(usage, { calls: 9, prompt_tokens: 61_000, completion_tokens: 4200, cached_tokens: 30_000, total_tokens: 65_200, budget: 1_200_000, compactions: 1, recoveries: 1, used_ratio: 0.054 });
  assert.equal(publicTokenUsage(undefined), undefined);
  assert.equal(caseBuildSuccess({ test_case_id: 'c', title: 't', token_usage: { total_tokens: 10, calls: 1 } }, 1).token_usage.total_tokens, 10);
});
