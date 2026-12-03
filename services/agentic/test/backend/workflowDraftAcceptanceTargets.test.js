const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { createRequire } = require('node:module');
const { resolve } = require('node:path');
const frontendRequire = createRequire(resolve(__dirname, '../../../platform/frontend/package.json'));
const ts = frontendRequire('typescript');
const frontend = {};
new Function('exports', ts.transpileModule(readFileSync(require.resolve('../../frontend/workflows/sprintDraftResults.ts'), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText)(frontend);
const publication = require('../../backend/workflows/acceptDraft');
const tasks = require('../../backend/workflows/artifactTasks');
const db = require('@hellotest/platform/backend/src/db');

test('a generation checkpoint needing input never reports an empty publication as saved', async t => {
  const run = { id: 'run', status: 'running', workflow_snapshot: {
    execution_mode: 'review', settings: { template_id: 'sprint-automator', library_publication_mode: 'automatic' },
    nodes: [{ id: 'generate', data: { kind: 'artifactTask', artifactTask: 'test-case-generation' } }]
  }, node_results: [{ node_id: 'generate', node_type: 'artifactTask', status: 'completed', output: {
    artifact_task: 'test-case-generation', generation_mode: 'native', verification: { status: 'needs_input' },
    data: [{ story_id: 'story', story_revision: 'revision', cases: [], test_case_generation: { verification: { status: 'needs_input' } } }]
  } }] };
  t.mock.method(db, 'prepare', sql => {
    assert.match(sql, /^SELECT \* FROM agentic_workflow_runs/);
    return { get: async () => run };
  });
  const result = await publication.publishNodeArtifacts({ run, node: { id: 'generate' }, user: { id: 'author' } });
  assert.deepEqual(result, { mode: 'automatic', status: 'skipped', receipts: [],
    manual_cases_saved: 0, automation_cases_saved: 0, requires_review: true, approved: false });
});

test('automatic publication holds partial automation and validated automation with missing or mismatched live proof', async t => {
  const cases = ['failed', 'receipt_missing', 'receipt_mismatch', 'partial'].map(verification => ({
    client_id: verification, title: 'Read catalog item', description: 'Verify the selected item.',
    requirement_ids: ['story'], steps: [{ action: 'Open the catalog item', expected_result: 'The item is visible.', step_type: 'web' }]
  }));
  const caseAssurance = cases.map(draft => ({ case_fingerprint: tasks.fingerprint(draft), verification: { status: 'passed' } }));
  const automation = cases.map(draft => ({ case_fingerprint: tasks.fingerprint(draft), steps: draft.steps,
    validation: { status: 'passed' }, verification_status: 'unverified', execution_evidence: { verification: draft.client_id } }));
  Object.assign(automation.at(-1),{completion_status:'partial',validation:{status:'partial'}});
  const run = { id: 'run', status: 'running', workflow_snapshot: {
    execution_mode: 'review', settings: { template_id: 'sprint-automator', library_publication_mode: 'automatic' },
    nodes: [{ id: 'build', data: { kind: 'artifactTask', artifactTask: 'automation-engineer' } }]
  }, node_results: [{ node_id: 'build', node_type: 'artifactTask', status: 'completed', output: {
    artifact_task: 'automation-engineer', generation_mode: 'native', verification: { status: 'needs_input' },
    data: [{ story_id: 'story', story_revision: 'revision', cases, case_assurance: caseAssurance, automation,
      test_case_generation: { verification: { status: 'passed' }, cases } }]
  } }] };
  t.mock.method(db, 'prepare', sql => {
    assert.match(sql, /^SELECT \* FROM agentic_workflow_runs/);
    return { get: async () => run };
  });
  const result = await publication.publishNodeArtifacts({ run, node: { id: 'build' }, user: { id: 'author' } });
  assert.deepEqual(result, { mode: 'automatic', status: 'skipped', receipts: [],
    manual_cases_saved: 0, automation_cases_saved: 0,
    requires_review: true, approved: false });
});

test('each nested case acceptance selects its own recorded assessment and automation across Story iterations', async t => {
  const user = { id: 'actor', role: 'member' }, receipts = new Map(), requests = [];
  t.mock.method(tasks, 'access', async () => {});
  t.mock.method(tasks, 'loadStory', async (_run, _user, packet) => ({ id: packet.story_id, project_id: 'project' }));
  t.mock.method(require('@hellotest/platform/backend/public/applicationAccess'), 'getAppType', async () => ({ id: 'app', project_id: 'project', type: 'api' }));
  t.mock.method(db, 'transaction', operation => async () => operation());
  t.mock.method(db, 'prepare', sql => ({
    get: async (...args) => sql.startsWith('SELECT request_hash,receipt FROM workflow_draft_acceptances')
      ? receipts.get(JSON.stringify([args[0], args[1], args[2], args[3]])) : null,
    run: async (...args) => {
      if (sql.startsWith('INSERT INTO workflow_draft_acceptances')) receipts.set(JSON.stringify([args[0], args[2], args[3], args[4]]), { request_hash: args[7], receipt: args[8] });
    }
  }));
  const app = { inject: async request => {
    requests.push(request);
    return { statusCode: 201, json: () => ({ id: `saved-${requests.length}` }) };
  } };
  const packets = ['first', 'second'].map(storyId => {
    const cases = [0, 1].map(index => ({ client_id: `${storyId}-${index}`, title: `${storyId} case ${index + 1}`, description: 'Read this case contract.',
      requirement_ids: [storyId], parameter_values: {}, steps: [{ action: `GET https://fixture.example/${storyId}/${index}`, expected_result: 'Status is 200', step_type: 'api' }] }));
    return { story_id: storyId, story_revision: 'revision', cases };
  });
  const generate = packets.map((packet, storyIndex) => ({ status: 'completed', iteration_path: ['each-story', storyIndex], output: { data: [packet] } }));
  const assess = [], automate = [];
  for (const [storyIndex, packet] of packets.entries()) for (const [caseIndex, draft] of packet.cases.entries()) {
    const iteration_path = ['each-story', storyIndex, 'each-case', caseIndex];
    const review = { client_id: draft.client_id, case_fingerprint: tasks.fingerprint(draft), verification: { status: 'passed' }, analysis: {} };
    const assessment = []; assessment[caseIndex] = review;
    const automated = { client_id: draft.client_id, case_index: caseIndex, case_fingerprint: tasks.fingerprint(draft),
      steps: draft.steps, validation: { status: 'passed' }, verification_status: 'unverified' };
    const row = { story_id: packet.story_id, story_revision: packet.story_revision, case_index: caseIndex, client_id: draft.client_id };
    assess.push({ status: 'completed', iteration_path, output: { data: [{ ...row, case_assurance: review }] },
      execution_context: { data: [{ ...packet, case_assurance: assessment }] } });
    automate.push({ status: 'completed', iteration_path, output: { data: [{ ...row, automation: [automated] }] },
      execution_context: { data: [{ ...packet, case_assurance: assessment, automation_by_case: { [draft.client_id]: automated } }] } });
  }
  const record = (node_id, iterations) => {
    const { iteration_path, ...latest } = iterations.at(-1);
    return { node_id, node_type: 'artifactTask', ...latest, iterations };
  };
  const run = { id: 'run', project_id: 'project', app_type_id: 'app', status: 'completed', execution_mode: 'review',
    node_results: [record('generate', generate), record('assess', assess), record('automate', automate)] };
  const results = frontend.collectSprintDrafts(run);
  for (const [storyIndex, result] of results.entries()) for (const [caseIndex, draft] of result.packet.cases.entries()) {
    for (const kind of ['manual', 'automation']) {
      const target = (kind === 'manual' ? result.manualTargets : result.automationTargets)[caseIndex];
      assert.ok(target, `${draft.client_id} needs its own ${kind} target`);
      const receipt = await publication.accept(app, { user, body: { node_id: target.nodeId, story_index: target.storyIndex,
        case_index: caseIndex, kind, ...(target.iterationPath ? { iteration_path: target.iterationPath } : {}) } }, run);
      assert.equal(receipt.story_id, packets[storyIndex].story_id);
      const payload = requests.at(-1).payload;
      assert.equal(payload.title, draft.title);
      assert.deepEqual(payload.steps, draft.steps);
      if (kind === 'automation') assert.deepEqual(payload.manual_test_case_ids, [`saved-${requests.length - 1}`]);
    }
  }
  assert.equal(requests.length, 8);
  assert.deepEqual(results[0].automationTargets.map(target => target.iterationPath), [['each-story', 0, 'each-case', 0], ['each-story', 0, 'each-case', 1]]);
  assert.deepEqual(results[1].automationTargets[0].iterationPath, ['each-story', 1, 'each-case', 0]);
  assert.equal(results[1].automationTargets[1].iterationPath, undefined, 'The latest current record remains an eligible target too.');
  const legacyPackets = packets.map(packet => ({ ...packet,
    case_assurance: packet.cases.map(draft => ({ case_fingerprint: tasks.fingerprint(draft), verification: { status: 'passed' } })),
    automation: packet.cases.map(draft => ({ case_fingerprint: tasks.fingerprint(draft), steps: draft.steps, validation: { status: 'passed' } })) }));
  const legacy = { ...run, id: 'legacy-run', node_results: [{ node_id: 'legacy', node_type: 'artifactTask', status: 'completed', output: { data: legacyPackets } }] };
  for (const result of frontend.collectSprintDrafts(legacy)) for (const [caseIndex, draft] of result.packet.cases.entries()) {
    for (const kind of ['manual', 'automation']) {
      const target = (kind === 'manual' ? result.manualTargets : result.automationTargets)[caseIndex];
      assert.equal(target.nodeId, 'legacy');
      await publication.accept(app, { user, body: { node_id: target.nodeId, story_index: target.storyIndex, case_index: caseIndex, kind } }, legacy);
      assert.equal(requests.at(-1).payload.title, draft.title);
    }
  }
  assert.equal(requests.length, 16, 'Every legacy cumulative packet case remains independently acceptable.');
});

test('direct manual automation saves a linked revision-pinned draft and reuses its acceptance receipt',async t=>{
  const source={id:'manual',revision:4,title:'Search the Catalog',description:'Look up a named item'};
  const hooks=[{id:'setup',scope:'test',phase:'pre',target_kind:'test',target_id:'setup-case',fail_behavior:'fail-run'}];
  const draft={title:source.title,description:source.description,authoring_mode:'structured',execution_hooks:hooks,
    steps:[{action:'Search the catalog',expected_result:'The result is visible',step_type:'web'}]};
  const generated={steps:draft.steps.map(item=>({...item,automation_code:"await expect(page.getByText('result')).toBeVisible()"})),
    execution_context:{test_data_set_id:'reviewed-dataset'},
    validation:{status:'passed'},verification_status:'verified',verification:{status:'passed',verification_id:'verify-fixture'}};
  let current=4, previous=null;
  t.mock.method(tasks,'access',async()=>{});
  t.mock.method(require('../../backend/workflows/manualAutomationTask'),'loadSource',async()=>({source:{...source,revision:current},draft}));
  t.mock.method(db,'transaction',operation=>async()=>operation());
  const locks=[];
  t.mock.method(db,'prepare',sql=>({
    get:async()=>sql.includes('SELECT request_hash,receipt')?previous:sql.includes('FOR UPDATE')?(locks.push('case'),{id:source.id}):null,
    all:async()=>{if(sql.includes('FOR SHARE'))locks.push('steps');return [];},
    run:async(...args)=>{if(sql.includes('INSERT INTO workflow_draft_acceptances'))previous={request_hash:args[5],receipt:args[6]};}
  }));
  const create=t.mock.method(require('@hellotest/testing/backend/services/testCase.service'),'createTestCase',async()=>({id:'saved-automation'}));
  const run={id:'run',project_id:'project',app_type_id:'app',execution_mode:'review',status:'completed',
    workflow_snapshot:{nodes:[{id:'build',data:{kind:'artifactTask',artifactTask:'automation-engineer',automationSource:'manual_case'}}]},
    node_results:[{node_id:'build',node_type:'artifactTask',status:'completed',output:{artifact_task:'automation-engineer',generation_mode:'native',
      data:{manual_case:{...source,source_fingerprint:tasks.fingerprint(draft)},automation:generated}}}]};
  const request={user:{id:'actor'},body:{node_id:'build',story_index:0,case_index:0,kind:'automation'}};
  current=5;
  await assert.rejects(publication.accept(null,request,run),/manual Test Case changed/);
  assert.equal(create.mock.callCount(),0);
  current=4;
  const saved=await publication.accept(null,request,run);
  assert.deepEqual(locks,['case','steps','case','steps']);
  assert.equal(saved.review_status,'pending');
  assert.equal(saved.verification_status,'unverified','The Library case must receive its own execution evidence.');
  assert.deepEqual(create.mock.calls[0].arguments[0].manual_test_case_ids,[source.id]);
  assert.deepEqual(create.mock.calls[0].arguments[0].test_data_set_ids,['reviewed-dataset']);
  assert.deepEqual(create.mock.calls[0].arguments[0].execution_hooks,hooks);
  assert.equal(create.mock.calls[0].arguments[0].steps[0].automation_code,generated.steps[0].automation_code);
  assert.equal((await publication.accept(null,request,run)).reused,true);
  assert.equal(create.mock.callCount(),1);
});
