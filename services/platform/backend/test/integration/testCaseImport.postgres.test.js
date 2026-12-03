const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
test('Test Case import preserves authoring relationships, is atomic and keeps durable replay-safe outcomes', { skip: process.env.TEST_CASE_IMPORT_POSTGRES !== '1', timeout: 120000 }, async t => {
  assert.match(new URL(process.env.DATABASE_URL).pathname, /^\/agent_verify_case_import_[a-z0-9_]+$/);
  const db = require('../../src/db'), obsDb = require('../../src/obsDb');
  const service = require('../../../../testing/backend/services/testCase.service');
  const transactions = require('../../services/workspaceTransaction.service');
  const queue = require('../../../../testing/backend/services/batchProcess.service');
  t.mock.method(queue, 'triggerProcessing', () => {});
  try {
    await db.query(fs.readFileSync(path.resolve(__dirname, '../../instance-setup-data/schema-setup/schema.sql'), 'utf8'));
    await require('../../src/db/bootstrap').ensureRuntimeSchema();
    await db.query(`INSERT INTO users(id,email,password_hash,name) VALUES ('author','author@example.test','no-login','Author'),('reviewer','reviewer@example.test','no-login','Reviewer');
      INSERT INTO projects(id,name) VALUES ('project','Import verification'),('foreign','Foreign');
      INSERT INTO app_types(id,project_id,name,type) VALUES ('web','project','Web','web'),('other','foreign','Other','web');
      INSERT INTO roles(id,name) VALUES ('role','Import member');
      INSERT INTO project_members(id,project_id,user_id,role_id) VALUES ('pa','project','author','role'),('pr','project','reviewer','role');
      INSERT INTO requirements(id,display_id,project_id,title) VALUES ('story','STORY-71','project','Sign in'),('foreign-story','STORY-72','foreign','Foreign');
      INSERT INTO test_suites(id,display_id,app_type_id,name) VALUES ('suite','TS-71','web','Smoke');
      INSERT INTO test_case_modules(id,display_id,app_type_id,name) VALUES ('module','TCM-71','web','Primary'),('inherited','TCM-72','web','Story Module');
      INSERT INTO test_case_module_requirements(module_id,requirement_id) VALUES ('inherited','story');
      INSERT INTO test_data_sets(id,project_id,app_type_id,name,mode,columns,rows) VALUES ('dataset','project','web','Accounts','key_value','["username"]','[{"username":"person"}]'),('foreign-data','foreign','other','Foreign','key_value','[]','[]');`);
    const steps = [{ action: 'Open @base_url', expected_result: 'Login appears', group_kind: 'reusable', group_name: 'Login setup' }, { action: 'Enter @username', expected_result: 'User input accepted', group_kind: 'local', group_name: 'Credentials' }];
    const row = { title: 'Import all metadata', description: 'Detailed\nDescription', status: 'ready', priority: 2, labels: ['smoke','authentication'], author: 'author@example.test', reviewer: 'reviewer@example.test', test_case_type: 'functional', authoring_mode: 'structured', requirements: 'STORY-71', suites: 'TS-71', modules: 'TCM-71', test_data_references: 'dataset', parameter_values: { base_url:'https://example.test', username:'person' }, steps, shared_groups: [{ name:'Login setup', steps:[steps[0]], parameter_values:{base_url:'https://example.test'} }] };
    const reviewedBatch = { file_name: 'reviewed.csv', import_source: 'csv', row_numbers: [26], rows: [row] };
    let receipt, imported;
    await t.test('preflight validates row and reference scope without creating suites, shared groups, or cases', async () => {
      const result = await service.preflightTestCaseImport({ app_type_id: 'web', batches: [{
        file_name: 'cases.csv', row_offset: 20, rows: [
          { ...row, suites: 'Future suite' }, { ...row, requirements: 'STORY-72' }, { ...row, priority: 99 }
        ]
      }] });
      assert.equal(result.failed, 2);
      assert.deepEqual(result.errors.map(error => [error.file_name, error.row]), [['cases.csv', 22], ['cases.csv', 23]]);
      assert.match(result.errors[0].message, /Story not found/);
      const reviewed = await service.preflightTestCaseImport({ app_type_id:'web', batches:[{
        ...reviewedBatch, row_numbers: [2, 13], rows: [row, { ...row, requirements: 'STORY-72' }]
      }] });
      assert.deepEqual(reviewed.errors.map(error => [error.file_name, error.row]), [['reviewed.csv', 13]]);
      for (const [table, count] of [['test_suites', 1], ['shared_step_groups', 0], ['test_cases', 0]]) {
        assert.equal((await db.prepare(`SELECT count(*)::int AS count FROM ${table}`).get()).count, count);
      }
    });
    await t.test('queued receipt exists before worker execution and results link every authored field', async () => {
      receipt = await queue.queueTestCaseImport({ app_type_id:'web', batches:[reviewedBatch], created_by:'author', import_source:'csv' });
      const queued = await obsDb.prepare('SELECT * FROM batch_process_jobs WHERE transaction_id = ?').get(receipt.transaction_id);
      assert.equal(queued.status,'queued');
      assert.equal((await transactions.getTransaction(receipt.transaction_id)).status,'queued');
      await queue.processQueuedJobs();
      const finishedJob = await obsDb.prepare('SELECT status, result FROM batch_process_jobs WHERE transaction_id = ?').get(receipt.transaction_id);
      assert.equal(finishedJob.status, 'completed');
      imported = finishedJob.result;
      assert.equal(imported.imported,1,JSON.stringify(imported.errors));
      assert.equal(imported.failed,0);
      assert.equal(imported.created[0].row,26);
      assert.equal(imported.created[0].file_name,'reviewed.csv');
      const item = await service.getTestCase(imported.created[0].id);
      assert.deepEqual(item.labels,['smoke','authentication']);
      assert.equal(item.author_id,'author'); assert.equal(item.reviewer_id,'reviewer'); assert.equal(item.review_status,'pending'); assert.equal(item.status,'draft');
      assert.deepEqual(item.requirement_ids,['story']); assert.deepEqual(item.suite_ids,['suite']);
      assert.deepEqual(item.module_ids.sort(),['inherited','module']); assert.deepEqual(item.test_data_set_ids,['dataset']);
      assert.equal(item.parameter_values.username,'person');
      const stored = await db.prepare('SELECT * FROM test_steps WHERE test_case_id = ? ORDER BY step_order').all(item.id);
      assert.equal(stored.length,2); assert.equal(stored[0].group_kind,'reusable'); assert.ok(stored[0].reusable_group_id); assert.equal(stored[1].group_kind,'local');
      assert.notEqual(stored[0].group_id,stored[1].group_id);
      const artifact = await transactions.getTransactionArtifact(imported.artifact_id);
      const result = JSON.parse(artifact.content);
      assert.equal(result.created[0].id,item.id); assert.match(result.created[0].display_id,/^TC[-_]/); assert.equal(result.transaction_id,receipt.transaction_id);
      assert.equal((await transactions.getTransaction(receipt.transaction_id)).metadata.import_results_artifact_id, artifact.id);
      assert.equal((await transactions.listTransactionArtifacts(receipt.transaction_id)).length, 1);
    });
    await t.test('linked case summaries and run history use Story or Suite scope before the recent limit', async () => {
      const catalog = require('../../../../manual/backend/services/requirementCatalog.service');
      const caseId = imported.created[0].id;
      const [linked] = await catalog.getLinkedTestCaseSummaries({ project_id: 'project', test_case_ids: [caseId] });
      assert.equal(linked.title, row.title);
      assert.equal(linked.author_id, 'author');
      assert.equal(linked.reviewer_id, 'reviewer');
      assert.deepEqual(await catalog.getLinkedTestCaseSummaries({ project_id: 'foreign', test_case_ids: [caseId] }), []);
      await db.query(`INSERT INTO executions(id,project_id,app_type_id,status,trigger,created_at) VALUES
        ('scoped-suite-run','project','web','passed','manual','2026-01-02'),
        ('direct-run','project','web','passed','manual','2026-01-03'),
        ('unrelated-recent-run','project','web','passed','manual','2026-02-03');
        INSERT INTO execution_suites(execution_id,suite_id,suite_name) VALUES ('scoped-suite-run','suite','Smoke');`);
      for (const execution of ['scoped-suite-run', 'direct-run']) {
        await db.prepare("INSERT INTO execution_results(id,execution_id,test_case_id,app_type_id,suite_id,status,created_at) VALUES(?,?,?,'web','suite','passed','2026-01-02')").run(`${execution}-result`, execution, caseId);
      }
      const suiteHistory = await require('../../../../testing/backend/services/executionResult.service').getExecutionResults({
        project_id: 'project', app_type_id: 'web', suite_id: 'suite', run_limit: 1, projection: 'summary'
      });
      assert.deepEqual(suiteHistory.map(result => [result.execution_id, result.execution_status]), [['scoped-suite-run', 'passed']]);
      const storyHistory = await require('../../../../testing/backend/services/executionHistory.service').list({ projectId: 'project', appTypeId: 'web', requirementId: 'story' });
      assert.equal(storyHistory.length, 2);
      assert.ok(storyHistory.every(result => result.test_case_id === caseId));
    });
    await t.test('retry preserves edited imported case and never overwrites an existing shared group', async () => {
      const id = imported.created[0].id;
      await db.prepare('UPDATE test_cases SET title = ? WHERE id = ?').run('Author edited after import',id);
      const replay = await service.bulkImportTestCases({ app_type_id:'web', batches:[reviewedBatch], created_by:'author', transaction_id:receipt.transaction_id });
      assert.equal(replay.created[0].id,id); assert.equal((await service.getTestCase(id)).title,'Author edited after import');
      assert.equal((await db.prepare('SELECT COUNT(*)::int AS count FROM test_cases').get()).count,1);
      const original = await db.prepare("SELECT steps FROM shared_step_groups WHERE name = 'Login setup'").get();
      const second = await service.bulkImportTestCases({app_type_id:'web',created_by:'author',rows:[{...row,title:'Another import',steps:[{...steps[0],action:'Imported snapshot variation'}]}]});
      assert.equal(second.imported,1,JSON.stringify(second.errors));
      assert.deepEqual((await db.prepare("SELECT steps FROM shared_step_groups WHERE name = 'Login setup'").get()).steps, original.steps);
    });
    await t.test('invalid rows fail individually, roll back side effects and persist complete failure evidence', async () => {
      const result = await service.bulkImportTestCases({app_type_id:'web',created_by:'author',rows:[
        {title:'Missing Story',requirements:'STORY-72'},
        {title:'Foreign data',test_data_references:'foreign-data'},
        {title:'Unknown explicit Suite',suite_ids:['nonexistent-suite-id']},
        {title:'Multiple primary modules',modules:'Primary|Story Module'},
        {title:'Rollback suite and group',suites:'Must roll back',shared_groups:[{name:'Rollback group',steps:[{action:'Temporary'}]}],steps:[{action:'Missing reference',group_kind:'reusable',reusable_group_id:'foreign-group'}]},
        {title:'Invalid priority',priority:200},
        {title:'Valid unaffected row',steps:[{action:'Check',expected_result:'Pass'}]}
      ]});
      assert.equal(result.imported,1); assert.equal(result.failed,6);
      assert.equal((await db.prepare("SELECT COUNT(*)::int AS count FROM test_suites WHERE name = 'Must roll back'").get()).count,0);
      assert.equal((await db.prepare("SELECT COUNT(*)::int AS count FROM shared_step_groups WHERE name = 'Rollback group'").get()).count,0);
      const trace=JSON.parse((await transactions.getTransactionArtifact(result.artifact_id)).content);
      assert.equal(trace.errors.length,6); assert.equal(trace.errors[0].row,1); assert.match(trace.errors[0].message,/Story not found/);
    });
  } finally { await Promise.all([db.close(),obsDb.close()]); }
});
