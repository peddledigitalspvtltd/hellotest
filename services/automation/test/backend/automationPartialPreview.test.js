const assert = require('node:assert/strict');
const test = require('node:test');
const { partialPreview } = require('../../backend/lib/build/automationPartialPreview');

const steps = [
  { id: 'open', step_order: 1, step_type: 'web', action: 'Open registration', expected_result: 'Registration appears' },
  { id: 'submit', step_order: 2, step_type: 'web', action: 'Register with @t.account', expected_result: 'Account is created', automation_code: 'old code' },
  { id: 'check', step_order: 3, step_type: 'api', action: 'Read the account', expected_result: 'HTTP 200', api_request: { url: '/old' } }
];
const prefix = [{ step: steps[0], automation_code: 'await page.goto("/registration");' }];
const blocker = {
  code: 'AUTOMATION_DEPENDENCY_MISSING', active_step_id: 'submit', effect_dispatched: true,
  blocked_steps: [
    { step_id: 'submit', dependency_type: 'parameter', reason: 'Supply private fixture-token', required_parameters: ['t.account'] },
    { step_id: 'unknown', reason: 'A foreign section must not appear.' }
  ]
};
const projectText = value => value.replace('fixture-token', '[private parameter value]');

test('partial preview retains the validated instructions and exact pending intent', () => {
  const result = partialPreview({ steps, updates: prefix, error: blocker, projectText });
  assert.equal(result.validation.status, 'partial');
  assert.equal(result.verification_status, 'unverified');
  assert.deepEqual(result.completed_step_ids, ['open']);
  assert.deepEqual(result.pending_step_ids, ['submit', 'check']);
  assert.equal(result.total_sections, 3);
  assert.equal(result.steps[0].automation_code, prefix[0].automation_code);
  assert.equal(result.steps[1].expected_result, 'Account is created');
  assert.equal(result.steps[1].automation_code, null);
  assert.equal(result.steps[2].api_request, null);
  assert.equal(result.side_effects.browser_effect_dispatched, true);
  assert.equal(result.executable, undefined);
  assert.deepEqual(result.blocked_steps, [{ step_id: 'submit', step_order: 2, dependency_type: 'parameter',
    reason: 'Supply private [private parameter value]', required_context: [], required_parameters: ['t.account'] }]);
});

test('a partial browser build records the affected step and safe failure reason', () => {
  const result = partialPreview({ steps, updates:prefix, projectText, error:{
    code:'AUTOMATION_BROWSER_TOOL_BUDGET_EXHAUSTED', active_step_id:'submit', message:'private lower-level runner response'
  } });
  assert.equal(result.blocked_steps[0].code,'AUTOMATION_BROWSER_TOOL_BUDGET_EXHAUSTED');
  assert.equal(result.blocked_steps[0].step_order,2);
  assert.match(result.blocked_steps[0].reason,/browser observation limit/);
  assert.doesNotMatch(JSON.stringify(result),/private lower-level runner response/);
});

test('a provider timeout returns validated earlier sections with no executable assertion for the interrupted section', () => {
  const error = {code:'DEPENDENCY_TIMEOUT', dependency:'llm-provider', failure_stage:'model', active_step_id:'submit',
    effect_dispatched:true, publicMessage:'PRIVATE_PROVIDER_MESSAGE'};
  const result = partialPreview({steps,updates:prefix,projectText,error});
  assert.equal(result.completion_status,'partial');
  assert.equal(result.verification_status,'unverified');
  assert.deepEqual(result.completed_step_ids,['open']);
  assert.equal(result.steps[1].automation_code,null);
  assert.equal(result.blocked_steps[0].code,'DEPENDENCY_TIMEOUT');
  assert.equal(result.blocked_steps[0].step_order,2);
  assert.match(result.blocked_steps[0].reason,/model timed out/);
  assert.doesNotMatch(JSON.stringify(result),/PRIVATE_PROVIDER_MESSAGE/);
  for (const changes of [{dependency:'testengine'}, {failure_stage:'browser'}, {outcome_unknown:true}]) {
    assert.equal(partialPreview({steps,updates:prefix,projectText,error:{...error,...changes}}),null);
  }
});

test('blocked first sections remain visible and unknown effects, revoked access, and invalid receipts are not partial drafts', () => {
  const blocked = partialPreview({ steps, updates: [], error: blocker, projectText });
  assert.equal(blocked.completion_status, 'blocked');
  assert.equal(blocked.completed_sections, 0);
  for (const detail of [{ outcome_unknown: true }, { action_outcome: 'unknown' }, { statusCode: 403 }, { name: 'AbortError' }, { failure_stage: 'save' }]) {
    assert.equal(partialPreview({ steps, updates: prefix, error: { ...blocker, ...detail }, projectText }), null);
  }
  for (const updates of [[...prefix, ...prefix], [{ step: { id: 'foreign' } }], steps.map(step => ({ step }))]) {
    assert.equal(partialPreview({ steps, updates, error: blocker, projectText }), null);
  }
  assert.equal(partialPreview({ steps, updates: [], error: { code: 'AUTOMATION_BUILD_INCOMPLETE' }, projectText }), null);
});
