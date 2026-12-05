const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const { randomUUID } = require('node:crypto');

test('full web recording commits through real nested step transactions without changing its manual source or shared definition', {
  skip: process.env.WEB_RECORDER_POSTGRES_TEST !== '1', timeout: 120000
}, async t => {

  const target = new URL(process.env.DATABASE_URL);
  assert.match(target.pathname, /^\/agent_verify_web_recorder_[0-9]+$/);
  assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(target.hostname));
  assert.equal(process.env.DATABASE_URL, process.env.OBS_DATABASE_URL);
  const db = require('@hellotest/platform/backend/src/db'), obs = require('@hellotest/platform/backend/src/obsDb');
  try {
    assert.equal((await db.prepare("SELECT to_regclass('public.projects') AS present").get()).present, null, 'Use an empty disposable recorder database.');
    await db.query(fs.readFileSync(path.resolve(__dirname, '../../../platform/backend/instance-setup-data/schema-setup/schema.sql'), 'utf8'));
    await require('../../../platform/backend/src/db/bootstrap').ensureRuntimeSchema();
    await require('../../../platform/backend/src/obsDb/bootstrap').ensureRuntimeSchema();
    const author = randomUUID(), project = randomUUID(), app = randomUUID();
    await db.prepare("INSERT INTO users(id,email,password_hash,name,status,is_workspace_admin) VALUES(?,?,'no-login','Recorder fixture','active',TRUE)").run(author, `${author}@example.test`);
    await db.prepare("INSERT INTO projects(id,name) VALUES(?,'Disposable web recording')").run(project);
    await db.prepare("INSERT INTO app_types(id,project_id,name,type) VALUES(?,?,'Recorder fixture','web')").run(app, project);
    await db.prepare("INSERT INTO project_members(id,project_id,user_id,role_id) VALUES(?,?,?,'role-admin')").run(randomUUID(), project, author);
    const cases = require('@hellotest/testing/backend/services/testCase.service');
    const steps = require('@hellotest/testing/backend/services/testStep.service');
    const groups = require('../../../testing/backend/services/sharedStepGroup.service');
    const preparation = require('../../backend/services/automationCasePreparation.service');
    const filename = require.resolve('../../backend/services/aiAutomationBuilder.service'), loaded = { exports: {} };
    new Function('require', 'exports', 'module', `${fs.readFileSync(filename, 'utf8')}\nmodule.exports._applyRecorderSteps=applyRecorderSteps;`)(createRequire(filename), loaded.exports, loaded);
    const apply = loaded.exports._applyRecorderSteps;
    const read = id => db.prepare('SELECT * FROM test_steps WHERE test_case_id=? ORDER BY step_order,id').all(id);
    const source = await cases.createTestCase({ app_type_id: app, title: 'Manual account journey', automated: 'no', created_by: author,
      parameter_values: {'t.account':'manual-account','t.stale':'manual-only','t.login':'configured-login'}, steps: [
      { action: 'Prepare account', step_type: 'api', api_request: { method: 'POST', url: 'https://fixture.test/account', headers: [{key:'X-Account',value:'@t.account'}] } },
      { action: 'Remove account', step_type: 'api', api_request: { method: 'DELETE', url: 'https://fixture.test/account' } }
    ] });
    const shared = await groups.createSharedStepGroup({ app_type_id: app, name: 'Reusable manual sign-in', created_by: author, steps: [
      { action: 'Enter name', expected_result: 'Name entered', step_type: 'web' },
      { action: 'Enter password', expected_result: 'Password entered', step_type: 'web' },
      { action: 'Submit old flow', expected_result: 'Old confirmation', step_type: 'web' }
    ] });
    await steps.insertSharedStepGroup({ test_case_id: source.id, shared_step_group_id: shared.id, insert_after_step_id: (await read(source.id))[0].id });
    const manualBefore = await read(source.id);
    const prepared = await preparation.prepareAutomationTarget({ testCaseId: source.id, createdBy: author, startUrl: 'https://fixture.test/form' });
    const automation = await cases.getTestCase(prepared.test_case_id), initial = await read(automation.id);
    const sharedBefore = await groups.getSharedStepGroup(shared.id);
    const definition = ({ usage_count, used_test_cases, ...value }) => value;
    const assertSharedDefinition = async () => {
      const current = await groups.getSharedStepGroup(shared.id);
      assert.deepEqual(definition(current), definition(sharedBefore));
      assert.equal(current.usage_count, 1, 'The replaced automation rows no longer count as shared-group references.');
      assert.deepEqual(current.used_test_cases.map(row => row.id), [source.id]);
    };
    assert.equal(initial.filter(row => row.reusable_group_id === shared.id).length, 3);
    const candidate = index => ({ source_action_index: index, action: `Recorded action ${index}`, expected_result: '', step_type: 'web', keyword: 'web.click', automation_code: `await page.locator("#recorded-${index}").click();` });
    const save = async (candidates, expectedSteps, privateParameterNames) => apply({ testCase: automation, stepCandidates: candidates, expectedSteps: expectedSteps || await read(automation.id), createdBy: author, privateParameterNames });

    await t.test('replacement removes surplus web rows, detaches reused groups and retains API order and manual source', async () => {
      await cases.updateTestCase(automation.id,{parameter_values:{'t.own':'case-owned'}});
      const section = initial.find(row => row.step_type === 'web');
      const savedSection = await apply({testCase:automation,stepCandidates:[candidate(0)],targetStepId:section.id,expectedSteps:initial,createdBy:author});
      assert.equal(savedSection[0].step_id,section.id);
      const linkedBefore=await cases.withParameterDefaults(await cases.getTestCase(automation.id),{projectId:project});
      assert.equal(linkedBefore.test_data_options.linked_manual_parameter_policy,undefined);
      assert.equal(linkedBefore.inherited_parameter_values['t.stale'],'manual-only');
      const binding={...candidate(2),automation_code:'await page.locator("#login").fill("@t.login");'};
      const result = await save([candidate(1), binding]), saved = await read(automation.id);
      assert.equal(result.length, 2);
      assert.deepEqual(saved.map(row => row.action), ['Prepare account', 'Recorded action 1', 'Recorded action 2', 'Remove account']);
      assert.deepEqual(saved.map(row => row.step_order), [1, 2, 3, 4]);
      assert.deepEqual(saved.filter(row => row.step_type === 'api').map(row => row.api_request), initial.filter(row => row.step_type === 'api').map(row => row.api_request));
      assert.ok(saved.filter(row => row.step_type === 'web').every(row => !row.group_id && !row.reusable_group_id && !row.expected_result));
      const stored=await cases.getTestCase(automation.id);
      assert.equal(stored.automation_status,'ready');
      assert.equal(stored.test_data_options.linked_manual_parameter_policy,'recorded_plan');
      assert.deepEqual(stored.manual_test_case_ids,[source.id]);
      const projected=await cases.withParameterDefaults(stored,{projectId:project});
      assert.deepEqual(projected.inherited_parameter_values,{'t.account':'manual-account','t.login':'configured-login'});
      assert.deepEqual(projected.effective_parameter_values,{'t.account':'manual-account','t.login':'configured-login','t.own':'case-owned'});
      const plan=await require('../../../testing/backend/services/runParameterPlan.service').buildRunParameterPlan({
        project_id:project,app_type_id:app,test_case_ids:[automation.id]
      });
      assert.deepEqual(plan.parameters.map(item=>item.name).sort(),['t.account','t.login','t.own']);
      await cases.updateTestCase(automation.id,{test_data_options:{override_shared_sections:false}});
      assert.equal((await cases.getTestCase(automation.id)).test_data_options.linked_manual_parameter_policy,'recorded_plan');
      assert.deepEqual(await read(source.id), manualBefore);await assertSharedDefinition();
    });

    await t.test('expansion creates additional rows inside nested real transactions with stable final order', async () => {
      const before = await read(automation.id), result = await save([candidate(1), candidate(2), candidate(3), candidate(4)]), saved = await read(automation.id);
      assert.equal(result.filter(row => row.operation === 'created').length, 2);
      assert.deepEqual(saved.map(row => row.action), ['Prepare account', 'Recorded action 1', 'Recorded action 2', 'Recorded action 3', 'Recorded action 4', 'Remove account']);
      assert.deepEqual(saved.map(row => row.step_order), [1, 2, 3, 4, 5, 6]);
      assert.deepEqual(saved.filter(row => row.step_type === 'web').slice(0, 2).map(row => row.id), before.filter(row => row.step_type === 'web').map(row => row.id));
      assert.deepEqual(await read(source.id), manualBefore);await assertSharedDefinition();
    });

    await t.test('a deferred database commit failure rolls back updates, inserts, removals and readiness', async () => {
      const before = await read(automation.id), caseBefore = await cases.getTestCase(automation.id);
      await db.query(`CREATE FUNCTION fixture_reject_recorder_commit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.test_case_id='${automation.id}' THEN RAISE EXCEPTION 'Fixture rejects recorder commit' USING ERRCODE='23514'; END IF; RETURN NULL; END $$`);
      await db.query('CREATE CONSTRAINT TRIGGER fixture_recorder_commit AFTER INSERT OR UPDATE ON test_steps DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION fixture_reject_recorder_commit()');
      try {
        await assert.rejects(save([candidate(91), candidate(92), candidate(93), candidate(94), candidate(95)], before, ['r.recorded_secret_91']), /Fixture rejects recorder commit/);
        assert.deepEqual(await read(automation.id), before);
        assert.equal(String((await cases.getTestCase(automation.id)).updated_at), String(caseBefore.updated_at));
        assert.deepEqual((await cases.getTestCase(automation.id)).test_data_options, caseBefore.test_data_options);
      } finally { await db.query('DROP TRIGGER fixture_recorder_commit ON test_steps');await db.query('DROP FUNCTION fixture_reject_recorder_commit()'); }
      assert.deepEqual(await read(source.id), manualBefore);await assertSharedDefinition();
    });

    await t.test('a changed plan is rejected before stale recording writes and empty capture preserves it', async () => {
      const stale = await read(automation.id);
      await steps.updateTestStep(stale[1].id, { action: 'Concurrent user edit' }, { syncSharedGroup: false });
      const latest = await read(automation.id);
      await assert.rejects(save([candidate(1)], stale), { code: 'AUTOMATION_RECORDER_CASE_CHANGED' });
      assert.deepEqual(await read(automation.id), latest);
      assert.deepEqual(await save([]), []);assert.deepEqual(await read(automation.id), latest);
    });

    await t.test('a recording commits private input names without adding values to case data', async () => {
      const privateKey = 'r.recorded_secret_2';
      const entry = { ...candidate(2), action: 'Fill private input using @r.recorded_secret_2',
        automation_code: 'await page.locator("#private").fill("@r.recorded_secret_2");' };
      const original = await cases.getTestCase(automation.id);
      await save([entry], undefined, [privateKey]);
      const stored = await cases.getTestCase(automation.id);
      assert.deepEqual(stored.parameter_values, original.parameter_values);
      assert.deepEqual(stored.test_data_options.private_parameter_names, [privateKey]);
      assert.match((await read(automation.id)).find(row => row.step_type === 'web').automation_code, /@r\.recorded_secret_2/);
    });

    const imports = require('../../backend/services/recordingImport.service').createRecordingImportService({ db });
    const identity = sessionId => ({ projectId: project, sourceCaseId: automation.id, userId: author, sessionId,
      transactionId: randomUUID(), parameterBindings: [], capture: { id: sessionId, status: 'stopped', actions: [{ index: 1, value: 'Private input only hashed in receipt identity' }] } });
    const importPlan = (input, candidates) => imports.commit(input, automation.id, async () => ({ test_case_id: automation.id,
      generated_step_count: candidates.length, step_updates: (await save(candidates)).map(({ automation_code, ...step }) => step) }));

    await t.test('the recording commits pending Test Params and data settings with the plan and replays that result safely', async () => {
      const data = require('@hellotest/testing/backend/services/testDataSet.service');
      const dataset = await data.createTestDataSet({ project_id: project, app_type_id: app, name: 'Recorded inputs', mode: 'table',
        columns: ['t.account'], rows: [{ 't.account': 'dataset account' }] });
      const before = await cases.getTestCase(automation.id), plan = await read(automation.id);
      const { recorderCaseDataPatch } = require('../../backend/lib/recording/automationRecorderCaseData');
      const caseData = { expected_revision: before.revision, parameter_values: { 't.account': 'fixture recorded value' }, test_data_set_ids: [dataset.id],
        test_data_options: { override_shared_sections: false, parameter_overrides: ['t.account'] } };
      const input = { ...identity('case-data-save'), caseData };
      const update = id => cases.updateTestCase(id, recorderCaseDataPatch(before, caseData), { syncSharedGroups: false });
      const applyData = options => apply({ testCase: before, stepCandidates: [candidate(88)], expectedSteps: plan, createdBy: author,
        saveCaseData: update, privateParameterNames: ['r.recorded_secret_88'], ...options });

      await assert.rejects(imports.commit(input, automation.id, async () => {
        await applyData();
        throw new Error('Fixture rejects combined recording commit');
      }), /Fixture rejects combined recording commit/);
      assert.deepEqual(await read(automation.id), plan);
      assert.equal(await imports.load(input), null);
      assert.deepEqual((await cases.getTestCase(automation.id)).parameter_values, before.parameter_values);
      assert.deepEqual((await cases.getTestCase(automation.id)).test_data_set_ids, before.test_data_set_ids);
      assert.deepEqual(await applyData({ stepCandidates: [], saveCaseData: () => assert.fail('Empty capture must not save test data') }), []);

      const saved = await imports.commit(input, automation.id, async () => {
        const applied = await applyData();
        return { test_case_id: automation.id, generated_step_count: applied.length, case_data_saved: true };
      });
      const updated = await cases.getTestCase(automation.id);
      assert.equal(saved.case_data_saved, true);
      assert.deepEqual(updated.test_data_set_ids, [dataset.id]);
      const effective = require('@hellotest/testing/backend/services/effectiveCaseDataSets.service');
      assert.equal((await effective.loadEffectiveCaseDataSets({ testCaseIds: [automation.id], projectId: project }))[0].id, dataset.id);
      assert.deepEqual(await effective.loadEffectiveCaseDataSets({ testCaseIds: [automation.id], projectId: project, includeOwnMapping: false }), []);
      assert.deepEqual(updated.parameter_values, caseData.parameter_values);
      assert.equal(updated.test_data_options.override_shared_sections, false);
      assert.deepEqual(updated.test_data_options.parameter_overrides, ['t.account']);
      assert.equal(updated.test_data_options.linked_manual_parameter_policy, 'recorded_plan');
      assert.deepEqual(updated.test_data_options.private_parameter_names, [...before.test_data_options.private_parameter_names, 'r.recorded_secret_88'].sort());
      assert.deepEqual(await imports.commit(input, automation.id, () => assert.fail('Retry must only reuse receipt')), { ...saved, idempotent_replay: true });
      await assert.rejects(imports.load({ ...input, caseData: { ...caseData, parameter_values: { 't.account': 'other value' } } }), { code: 'AUTOMATION_RECORDER_IMPORT_CONFLICT' });
      assert.ok(!JSON.stringify(await imports.load(input)).includes('fixture recorded value'));
    });

    await t.test('a lost response replays the committed full-plan receipt after later edits without replacing those edits', async () => {
      const input = identity('full-save'), result = await importPlan(input, [candidate(101), candidate(102)]);
      const recorded = await read(automation.id), edited = recorded.find(row => row.step_type === 'web');
      await steps.updateTestStep(edited.id, { action: 'Edited after successful recording' }, { syncSharedGroup: false });
      const beforeReplay = await read(automation.id);
      assert.deepEqual(await importPlan(input, [candidate(999)]), { ...result, idempotent_replay: true });
      assert.deepEqual(await read(automation.id), beforeReplay);
      const receipt = await db.prepare('SELECT result FROM automation_recording_imports WHERE recorder_session_id=?').get('full-save');
      assert.ok(!JSON.stringify(receipt).includes('Private input only hashed'));
      assert.ok(!JSON.stringify(receipt).includes('automation_code'));
      await assert.rejects(importPlan({ ...input, parameterBindings: [{ source_action_index: 1, parameter_reference: '@r.changed' }] }, [candidate(999)]), { code: 'AUTOMATION_RECORDER_IMPORT_CONFLICT' });
      await assert.rejects(importPlan({ ...input, capture: { ...input.capture, actions: [{ index: 1, value: 'Conflicting replacement capture' }] } }, [candidate(999)]), { code: 'AUTOMATION_RECORDER_IMPORT_CONFLICT' });
      assert.deepEqual(await read(automation.id), beforeReplay);
    });

    await t.test('concurrent retries import the plan once and replay the same row identities', async () => {
      const input = identity('concurrent-save');let writes = 0;
      const commit = () => imports.commit(input, automation.id, async () => { writes++;return { step_updates: await save([candidate(201), candidate(202)]) }; });
      const results = await Promise.all([commit(), commit()]);
      assert.equal(writes, 1);assert.equal(results.filter(result => result.idempotent_replay).length, 1);
      assert.deepEqual(results[0].step_updates.map(row => row.step_id), results[1].step_updates.map(row => row.step_id));
    });

    await t.test('a selected-section import and its receipt are atomic, preserve its prose, reject stale snapshots, and replay safely', async () => {
      const initial = await read(automation.id), target = initial.find(row => row.step_type === 'web'), input = { ...identity('section-save'), targetStepId: target.id };
      const run = () => imports.commit(input, automation.id, async () => ({ step_updates: await apply({ testCase: automation,
        stepCandidates: [candidate(301), candidate(302)], expectedSteps: initial, targetStepId: target.id, createdBy: author,
        privateParameterNames: ['r.recorded_secret_302'] }) }));
      const saved = await run(), after = await read(automation.id);
      assert.equal(saved.step_updates.length, 1);
      assert.equal(after.find(row => row.id === target.id).action, target.action);
      assert.match(after.find(row => row.id === target.id).automation_code, /recorded-301/);
      assert.match(after.find(row => row.id === target.id).automation_code, /recorded-302/);
      assert.ok((await cases.getTestCase(automation.id)).test_data_options.private_parameter_names.includes('r.recorded_secret_302'));
      assert.deepEqual(await run(), { ...saved, idempotent_replay: true });
      await assert.rejects(apply({ testCase: automation, stepCandidates: [candidate(999)], expectedSteps: initial, targetStepId: target.id, createdBy: author }), { code: 'AUTOMATION_RECORDER_CASE_CHANGED' });
      assert.deepEqual(await read(automation.id), after);
      const failed = { ...identity('section-rollback'), targetStepId: target.id };
      await assert.rejects(imports.commit(failed, automation.id, async () => {
        await apply({ testCase: automation, stepCandidates: [candidate(999)], targetStepId: target.id, createdBy: author });
        throw new Error('Receipt commit rejected');
      }), /Receipt commit rejected/);
      assert.deepEqual(await read(automation.id), after);
      assert.equal(await imports.load(failed), null);
    });

    await t.test('a reviewed Codegen import appends one ordered set of native rows under competing saves', async () => {
      const codegen = require('../../backend/services/automationCodegenImport.service');
      const caseRow = await codegen.loadCase(automation.id);
      const before = await read(automation.id);
      const input = `import { test, expect } from '@playwright/test';
test('Confirm receipt', async ({ page }) => {
  await page.goto('https://fixture.test/receipt');
  await page.getByTestId('confirm-receipt').click();
  await expect(page.getByRole('status')).toHaveText('Confirmed');
});`;
      const preview = await codegen.preview(caseRow, input);
      assert.equal(preview.ready, true);
      assert.deepEqual(await read(automation.id), before);
      const writes = await Promise.allSettled([
        codegen.append(caseRow, input, preview.preview_key), codegen.append(caseRow, input, preview.preview_key)
      ]);
      const saved = writes.find(write => write.status === 'fulfilled')?.value;
      assert.equal(saved?.created, 3);
      assert.equal(writes.find(write => write.status === 'rejected')?.reason.code, 'AUTOMATION_CODEGEN_PLAN_CHANGED');
      const after = await read(automation.id);
      assert.deepEqual(after.slice(0, before.length), before);
      assert.deepEqual(after.slice(before.length).map(row => row.id), saved.ids);
      assert.deepEqual(after.slice(before.length).map(row => row.automation_code), preview.sections.map(section => section.automation_code));
    });

    await t.test('draft Codegen preview creates one case and its exact translated source through the standard case API', async () => {
      const server = require('fastify')();
      server.decorate('authenticate', async request => { request.user = { id: author }; });
      server.decorate('requirePermission', (_permission, { projectId }) => async () => assert.equal(projectId, project));
      await server.register(require('../../../platform/backend/src/plugins/validator'));
      await server.register(require('../../../platform/backend/src/plugins/errorHandler'));
      await server.register(require('../../backend/routes/automationActivity.routes'));
      await server.register(require('../../../testing/backend/routes/testCases.routes'));
      const caseCount = async () => (await db.prepare('SELECT count(*)::int AS count FROM test_cases WHERE app_type_id = ?').get(app)).count;
      try {
        const before = await caseCount();
        const previewResponse = await server.inject({ method: 'POST', url: '/automation/codegen/preview', payload: {
          app_type_id: app, automation_case_type: 'web', source: `import { test, expect } from '@playwright/test';
            test('Review new order', async ({page}) => {
              await page.goto('https://fixture.test/checkout');
              await page.getByTestId('save').click();
              await expect(page.getByRole('status')).toHaveText('Saved');
            });`
        } });
        assert.equal(previewResponse.statusCode, 200, previewResponse.body);
        const preview = previewResponse.json();
        assert.equal(preview.ready, true);
        assert.equal(await caseCount(), before);
        const payload = { app_type_id: app, title: preview.title, automated: 'yes', automation_case_type: 'web',
          automation_start_url: preview.start_url, steps: preview.sections };
        const invalid = await server.inject({ method: 'POST', url: '/test-cases', payload: { ...payload, automation_case_type: 'api' } });
        assert.equal(invalid.statusCode, 422, invalid.body);
        assert.equal(await caseCount(), before);
        const created = await server.inject({ method: 'POST', url: '/test-cases', payload });
        assert.equal(created.statusCode, 200, created.body);
        const saved = await read(created.json().id);
        assert.deepEqual(saved.map(({ step_type, step_order, action, expected_result, automation_code }) => ({ step_type, step_order, action, expected_result, automation_code })),
          preview.sections.map(({ step_type, step_order, action, expected_result, automation_code }) => ({ step_type, step_order, action, expected_result: expected_result || null, automation_code })));
        assert.equal(await caseCount(), before + 1);
      } finally { await server.close(); }
    });
  } finally { await Promise.all([db.close(), obs.close()]); }
});
