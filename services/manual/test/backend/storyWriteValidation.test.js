const assert = require('node:assert/strict');
const test = require('node:test');
const { normalizeStoryTitle, normalizeDeliveryTargets } = require('../../backend/services/storyWriteValidation');

test('Story writes trim outer whitespace and reject blank or one-character titles', () => {
  assert.equal(normalizeStoryTitle('  Verify refund  '), 'Verify refund');
  for (const title of ['  ', ' a ']) assert.throws(() => normalizeStoryTitle(title), { statusCode: 400 });
});

test('Story target dates reject invalid days, historical typos and reversed milestones', () => {
  for (const dev_completion_target_date of ['2026-02-31', '2026-02-31T00:00:00Z', '1222-01-02', '10000-01-01']) {
    assert.throws(() => normalizeDeliveryTargets({ dev_completion_target_date }), { statusCode: 400 });
  }
  assert.throws(() => normalizeDeliveryTargets({ qa_completion_target_date: '2026-11-01' }, { dev_completion_target_date: '2026-11-02T00:00:00Z' }), /QA Completion Target Date must be on or after Dev/);
  assert.deepEqual(normalizeDeliveryTargets({ dev_completion_target_date: '2028-02-29', qa_completion_target_date: '2028-02-29T00:00:00Z' }), {
    dev: '2028-02-29T00:00:00.000Z', qa: '2028-02-29T00:00:00.000Z'
  });
  assert.deepEqual(normalizeDeliveryTargets({}, { dev_completion_target_date: '1333-01-01' }), { dev: '1333-01-01', qa: null });
});
