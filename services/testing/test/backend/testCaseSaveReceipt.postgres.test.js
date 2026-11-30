const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

test('Case save and preview receipts survive concurrent admission, lost replies and legacy aliases', {
  skip: process.env.TEST_CASE_RECEIPT_POSTGRES_TEST !== '1', timeout: 120_000
}, async () => {
  assert.match(new URL(process.env.DATABASE_URL).pathname, /^\/agent_verify_case_receipt_[a-z0-9_]+$/);
  const db = require('../../../platform/backend/src/db');
  const cases = require('../../backend/services/testCase.service');
  const jobs = require('../../../manual/backend/services/requirementGenerationJobs.service');
  const identitySchema = require('../../../platform/backend/src/db/automationCaseIdentitySchema');
  try {
    await db.query(fs.readFileSync(path.resolve(__dirname, '../../../platform/backend/instance-setup-data/schema-setup/schema.sql'), 'utf8'));
    for (const statement of require('../../../platform/backend/src/db/testCaseModuleMembershipSchema')) await db.query(statement);
    await db.query(`INSERT INTO users(id,email,password_hash,name) VALUES ('author','author@example.test','no-login','Author'),('other','other@example.test','no-login','Other');
      INSERT INTO projects(id,name) VALUES ('project','Receipt verification');
      INSERT INTO app_types(id,project_id,name,type) VALUES ('app','project','Web','web');
      INSERT INTO app_types(id,project_id,name,type) VALUES ('other-app','project','Other Web','web');
      INSERT INTO test_case_modules(id,app_type_id,name) VALUES ('module','app','Case receipts'),('foreign-module','other-app','Wrong application');
      INSERT INTO roles(id,name) VALUES ('role','Receipt member');
      INSERT INTO project_members(id,project_id,user_id,role_id) VALUES ('membership','project','author','role');
      INSERT INTO test_cases(id,app_type_id,display_id,title) VALUES ('historical','app','TC_61','Imported historical ID');`);

    // Simulate existing legacy aliases entering before the new reservation
    // trigger runs, then confirm migration seeding reserves both namespaces.
    await db.query('DROP TRIGGER test_case_identity_preserved ON test_cases');
    await db.query(`UPDATE test_cases SET legacy_display_ids='["TC_310000","AT_410000"]' WHERE id='historical'`);
    const resultIndex = identitySchema.findIndex(statement => statement.startsWith('ALTER TABLE execution_results'));
    for (const statement of identitySchema.slice(0, resultIndex)) await db.query(statement);

    const payload = {
      app_type_id: 'app', module_id: 'module', title: 'Save a Case once', created_by: 'author',
      source_idempotency_key: 'authoring:original', source_request_fingerprint: 'original-body',
      steps: [
        { action: 'Open the role catalogue', expected_result: 'Existing roles are shown' },
        { phase: 'precondition', action: 'Verify an authorized workspace session', expected_result: 'Role access is present' }
      ]
    };
    const concurrent = await Promise.all(Array.from({ length: 4 }, () => cases.createTestCase(payload)));
    assert.equal(new Set(concurrent.map(result => result.id)).size, 1);
    assert.equal(concurrent.filter(result => !result.idempotent_replay).length, 1);
    assert.ok(Number(concurrent[0].display_id.slice(3)) > 310000);
    const replay = await cases.createTestCase(payload);
    assert.equal(replay.id, concurrent[0].id);
    assert.equal(replay.idempotent_replay, true);
    assert.deepEqual(await cases.findCaseCreationReceipt('app', payload.source_idempotency_key), replay);
    assert.equal(await cases.findCaseCreationReceipt('other-app', payload.source_idempotency_key), null);
    assert.equal((await db.prepare('SELECT module_id FROM test_case_module_cases WHERE test_case_id=?').get(replay.id)).module_id, 'module');
    await assert.rejects(cases.createTestCase({ ...payload, module_id: 'foreign-module', source_idempotency_key: 'authoring:invalid-module' }), { code: 'TEST_CASE_MODULE_SCOPE_INVALID' });
    assert.equal(await cases.findCaseCreationReceipt('app', 'authoring:invalid-module'), null);
    assert.equal('source_request_fingerprint' in await cases.getTestCase(replay.id), false);
    await assert.rejects(cases.createTestCase({ ...payload, title: 'Other request', source_request_fingerprint: 'other-body' }), { code: 'TEST_CASE_CREATE_REQUEST_CHANGED' });
    const recordedSteps = await db.prepare('SELECT group_name, group_kind, action FROM test_steps WHERE test_case_id=? ORDER BY step_order').all(replay.id);
    assert.equal(recordedSteps[0].group_name, 'Preconditions');
    assert.equal(recordedSteps[0].group_kind, 'local');
    assert.match(recordedSteps[1].action, /role catalogue/i);

    await db.query(`INSERT INTO test_cases(id, app_type_id, title, automated, legacy_display_ids)
      VALUES ('auto', 'app', 'Old automation test', 'yes','["TC_510000"]')`);
    assert.equal((await db.prepare("SELECT display_id FROM test_cases WHERE id='auto'").get()).display_id, 'AT_410001');
    const afterImport = await cases.createTestCase({ app_type_id: 'app', title: 'After an explicit alias', created_by: 'author' });
    assert.equal(afterImport.display_id, 'TC_510001');

    const admission = { kind: 'case-library-design', userId: 'author', requestId: 'library-case:request', schedule: () => {},
      input: { project_id: 'project', app_type_id: 'app', requirement_ids: [], additional_context: 'Test the audit label.' } };
    const admitted = await Promise.all([jobs.createCaseLibraryGenerationJob(admission), jobs.createCaseLibraryGenerationJob(admission)]);
    assert.deepEqual(admitted[0], admitted[1]);
    assert.equal(admitted[0].status, 'queued');
    assert.equal('input_payload' in admitted[0], false);
    await assert.rejects(jobs.createCaseLibraryGenerationJob({ ...admission, input: { ...admission.input, additional_context: 'Another instruction.' } }), { code: 'AI_CASE_REQUEST_CHANGED' });
    await assert.rejects(jobs.getGenerationJob(admitted[0].id, 'project'), { statusCode: 404 });
    const scope = { id: admitted[0].id, projectId: 'project', appTypeId: 'app', userId: 'author' };
    await assert.rejects(jobs.getCaseLibraryGenerationJob({ ...scope, userId: 'other' }), { statusCode: 404 });
    await db.prepare("UPDATE ai_requirement_generation_jobs SET status='completed', result_payload=? WHERE id=?")
      .run({ cases: [{ title: 'Saved proposal' }] }, admitted[0].id);
    assert.deepEqual((await jobs.getCaseLibraryGenerationJob(scope)).result_payload, { cases: [{ title: 'Saved proposal' }] });

    const story = { userId: 'author', requestId: 'story-generation-identified', schedule: () => {}, input: {
      project_id: 'project', additional_context: 'A workspace admin can assign one role and see the saved membership in the user details.', max_requirements: 1
    } };
    const storyAdmissions = await Promise.all([jobs.createGenerationJob(story), jobs.createGenerationJob(story)]);
    assert.equal(storyAdmissions[0].id, story.requestId);
    assert.deepEqual(storyAdmissions[0], storyAdmissions[1]);
    assert.equal((await jobs.getGenerationJob(story.requestId, 'project')).status, 'queued');
    await assert.rejects(jobs.createGenerationJob({ ...story, userId: 'other' }), { statusCode: 409 });
  } finally {
    await db.close();
  }
});
