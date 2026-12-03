const assert = require('node:assert/strict');
const test = require('node:test');
const { buildNameLookup, resolveImportRow, readImportRowNumbers } = require('../../backend/services/testCaseImportResolution');

test('scope resolution validates real links and supports virtual definitions before database writes', async () => {
  const rowSuiteLookup = buildNameLookup([], 'name');
  const rowSharedLookup = buildNameLookup([], 'name');
  const lookups = {
    requirementLookup: buildNameLookup([{ id: 'story', display_id: 'STORY-1', title: 'Refunds' }], 'title'),
    moduleLookup: buildNameLookup([], 'name'), dataSetLookup: buildNameLookup([], 'name'), userLookup: buildNameLookup([], 'name')
  };
  const options = {
    rowSuiteLookup, rowSharedLookup,
    createSuite: name => ({ id: 'virtual-suite', name }),
    createGroup: (_definition, name) => ({ id: 'virtual-group', name }),
    buildSteps: row => row.steps
  };
  const result = await resolveImportRow({
    requirements: 'STORY-1', suites: '__proto__', shared_groups: [{ name: 'Refund setup', steps: [{ action: 'Prepare order' }] }],
    steps: [{ group_kind: 'reusable', group_name: 'Refund setup', action: 'Prepare order' }]
  }, lookups, options);
  assert.deepEqual(result.linkedStories, ['story']);
  assert.deepEqual(result.resolvedSuites, [{ id: 'virtual-suite', name: '__proto__' }]);
  assert.equal(result.importedSteps[0].reusable_group_id, 'virtual-group');
  await assert.rejects(resolveImportRow({ requirements: 'STORY-2' }, lookups, options), /Story not found/);
});

test('explicit source row numbers allow gaps and reject mismatched or colliding retry identities', () => {
  assert.equal(readImportRowNumbers(undefined, 2), undefined);
  assert.deepEqual(readImportRowNumbers([2, 8], 2), [2, 8]);
  for (const input of [null, [2], [2, 2], [8, 2], [0, 2], ['2', 8], [2, Number.MAX_SAFE_INTEGER + 1]]) {
    assert.throws(() => readImportRowNumbers(input, 2), { statusCode: 400 });
  }
});
