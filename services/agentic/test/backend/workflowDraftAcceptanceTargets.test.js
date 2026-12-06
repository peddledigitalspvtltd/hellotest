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

test('automatic publication holds partial automation and validated automation with unavailable inputs or live proof', async t => {
  const cases = ['failed', 'receipt_missing', 'receipt_mismatch', 'required_inputs', 'partial'].map(verification => ({
    client_id: verification, title: 'Read catalog item', description: 'Verify the selected item.',
    requirement_ids: ['story'], steps: [{ action: 'Open the catalog item', expected_result: 'The item is visible.', step_type: 'web' }]
  }));
  const caseAssurance = cases.map(draft => ({ case_fingerprint: tasks.fingerprint(draft), verification: { status: 'passed' } }));
  const automation = cases.map(draft => ({ case_fingerprint: tasks.fingerprint(draft), steps: draft.steps,
    validation: { status: 'passed' }, verification_status: 'unverified', execution_evidence: { verification: draft.client_id } }));
  Object.assign(automation.find((_, index) => cases[index].client_id === 'required_inputs'), {
    execution_evidence: { verification: 'not_requested' }, required_inputs: { required_parameters: ['r.catalog_id'] }
  });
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

test('current Sprint publication saves partial automation with its completed sections and marks it as needing the rest built', async t => {
  const actor = { id: 'actor' };
  const draft = { client_id: 'case-0', title: 'Create sprint', description: 'Create a sprint', requirement_ids: ['story'],
    steps: [{ action: 'Open sprints', expected_result: 'Sprints are listed', step_type: 'web' }, { action: 'Create a sprint', expected_result: 'The sprint is saved', step_type: 'web' }] };
  const built = [{ ...draft.steps[0], id: 's1', automation_code: 'await page.goto("/sprints");' }, { ...draft.steps[1], id: 's2', automation_code: null }];
  const partial = { case_fingerprint: tasks.fingerprint(draft), completion_status: 'partial', validation: { status: 'partial' }, verification_status: 'unverified',
    completed_step_ids: ['s1'], completed_sections: 1, total_sections: 2, steps: built, execution_evidence: { verification: 'not_requested' } };
  const none = { ...partial, completion_status: 'blocked', validation: { status: 'blocked' }, completed_step_ids: [], completed_sections: 0, steps: built.map(step => ({ ...step, automation_code: null })) };
  const run = { id: 'run', status: 'running', created_by: actor.id, project_id: 'project', app_type_id: 'app', workflow_snapshot: {
    execution_mode: 'review', settings: { template_id: 'sprint-automator', template_version: 9, library_publication_mode: 'automatic' },
    nodes: [{ id: 'generate', data: { kind: 'artifactTask', artifactTask: 'test-case-generation', maxCasesPerStory: 10 } }, { id: 'build', data: { kind: 'artifactTask', artifactTask: 'automation-engineer' } }]
  }, node_results: [{ node_id: 'build', node_type: 'artifactTask', status: 'completed', output: {
    artifact_task: 'automation-engineer', generation_mode: 'native', verification: { status: 'needs_input' },
    data: [{ story_id: 'story', story_revision: 'revision', cases: [draft, { ...draft, client_id: 'case-1' }], test_case_generation: { verification: { status: 'passed' }, cases: [draft, { ...draft, client_id: 'case-1' }] },
      case_assurance: [draft, { ...draft, client_id: 'case-1' }].map(item => ({ case_fingerprint: tasks.fingerprint(item), verification: { status: 'passed' } })),
      automation: [partial, { ...none, case_fingerprint: tasks.fingerprint({ ...draft, client_id: 'case-1' }) }] }]
  } }] };
  const saved = [], receipts = new Map();
  t.mock.method(tasks, 'access', async () => {});
  t.mock.method(tasks, 'loadStory', async () => ({ id: 'story', project_id: 'project' }));
  t.mock.method(require('@hellotest/platform/backend/public/projectAccess'), 'getProject', async () => ({ id: 'project' }));
  t.mock.method(require('@hellotest/platform/backend/public/applicationAccess'), 'getAppType', async () => ({ id: 'app', project_id: 'project', type: 'web' }));
  t.mock.method(require('@hellotest/testing/backend/services/testCase.service'), 'createTestCase', async payload => { saved.push(payload); return { id: `saved-${saved.length}` }; });
  t.mock.method(db, 'transaction', operation => async () => operation());
  t.mock.method(db, 'prepare', sql => ({
    get: async (...args) => {
      if (sql.startsWith('SELECT * FROM agentic_workflow_runs')) return run;
      if (sql.startsWith('SELECT status FROM agentic_workflow_runs')) return { status: 'running' };
      if (sql.startsWith('SELECT id,status,is_workspace_admin')) return { id: actor.id, status: 'active' };
      if (sql.startsWith('SELECT request_hash,receipt')) return receipts.get(args[2]);
      if (sql.startsWith('SELECT receipt FROM workflow_draft_acceptances')) return { receipt: { id: `manual-${args[2]}` } };
      return null;
    },
    run: async (...args) => { if (sql.startsWith('INSERT INTO workflow_draft_acceptances')) receipts.set(args[3], { request_hash: args[7], receipt: args[8] }); }
  }));
  const result = await publication.publishNodeArtifacts({ run, node: { id: 'build' }, user: actor });
  assert.equal(result.automation_cases_saved, 1, 'a case with at least one completed section is saved; one with nothing built has nothing to save');
  assert.deepEqual(saved[0].steps.map(step => Boolean(step.automation_code)), [true, false]);
  assert.equal(saved[0].automation_status === undefined || saved[0].automation_status === 'incomplete', true);
  const [receipt] = result.receipts;
  assert.deepEqual([receipt.build_verification_status, receipt.completed_sections, receipt.total_sections, receipt.requires_test_run], ['partial_automation', 1, 2, false]);
  const { terminalSummary } = require('../../backend/services/agenticWorkflowExecution.service')._internals;
  const text = terminalSummary(run, 'needs_review', [{ output: { verification: { status: 'needs_input' }, library_publication: result } }], 'Finished');
  assert.match(text, /Partial automation was saved with its completed sections/);
  assert.doesNotMatch(text, /Complete scripts await Test Engine verification/);
});

test('current Sprint publication saves complete scripts that need a full replay and preserves review status', async t => {
  const actor = { id: 'actor' };
  const live = { status: 'blocked', stopped_at_step_order: 1 };
  const isolated = { status: 'blocked', attempts: 0, error_code: 'AUTOMATION_VERIFICATION_UNSUPPORTED' };
  const variants = [
    { live_validation: live, execution_evidence: { verification: 'live_validation_blocked' } },
    { verification: isolated, execution_evidence: { verification: 'blocked' } },
    { live_validation: { ...live, required_parameters: ['@r.catalog_id'] }, execution_evidence: { verification: 'live_validation_blocked' } },
    { verification: { ...isolated, error_code: 'AUTOMATION_VERIFICATION_EXPECTED_RESULT_UNCOVERED' }, execution_evidence: { verification: 'blocked' } },
    { verification: { ...isolated, attempts: 1, outcome_unknown: true }, execution_evidence: { verification: 'blocked' } },
    { verification: { status: 'failed', attempts: 1 }, execution_evidence: { verification: 'failed' } },
    { live_validation: live, execution_evidence: { verification: 'live_validation_blocked' } }
  ];
  const cases = variants.map((_variant, index) => ({ client_id: `case-${index}`, title: `Catalog case ${index}`,
    description: 'Verify the selected item', requirement_ids: ['story'],
    steps: [{ action: 'Open the item', expected_result: 'The item is visible', step_type: 'web' }] }));
  const run = { id: 'run', status: 'running', created_by: actor.id, project_id: 'project', app_type_id: 'app', workflow_snapshot: {
    execution_mode: 'review', settings: { template_id: 'sprint-automator', template_version: 9, library_publication_mode: 'automatic' },
    nodes: [
      { id: 'generate', data: { kind: 'artifactTask', artifactTask: 'test-case-generation', maxCasesPerStory: 10 } },
      { id: 'build', data: { kind: 'artifactTask', artifactTask: 'automation-engineer' } }
    ]
  }, node_results: [{ node_id: 'build', node_type: 'artifactTask', status: 'completed', output: {
    artifact_task: 'automation-engineer', generation_mode: 'native', verification: { status: 'needs_input' },
    data: [{ story_id: 'story', story_revision: 'revision', cases, test_case_generation: { verification: { status: 'passed' }, cases },
      case_assurance: cases.map(draft => ({ case_fingerprint: tasks.fingerprint(draft), verification: { status: 'passed' } })),
      automation: cases.map((draft, index) => ({
        case_fingerprint: tasks.fingerprint(draft), validation: { status: 'passed' }, verification_status: 'unverified',
        steps: [{ ...draft.steps[0], automation_code: 'await expect(page.getByText("Item", { exact: true })).toBeVisible();' }],
        ...variants[index],
        // Simulate a step record with no executable source despite a passed metadata flag.
        ...(index === variants.length - 1 ? { steps: draft.steps } : {})
      }))
    }]
  } }] };
  const saved = [], receipts = new Map();
  t.mock.method(tasks, 'access', async () => {});
  t.mock.method(tasks, 'loadStory', async () => ({ id: 'story', project_id: 'project' }));
  t.mock.method(require('@hellotest/platform/backend/public/projectAccess'), 'getProject', async () => ({ id: 'project' }));
  t.mock.method(require('@hellotest/platform/backend/public/applicationAccess'), 'getAppType', async () => ({ id: 'app', project_id: 'project', type: 'web' }));
  t.mock.method(require('@hellotest/testing/backend/services/testCase.service'), 'createTestCase', async payload => {
    saved.push(payload);
    return { id: `saved-${saved.length}` };
  });
  t.mock.method(db, 'transaction', operation => async () => operation());
  t.mock.method(db, 'prepare', sql => ({
    get: async (...args) => {
      if (sql.startsWith('SELECT * FROM agentic_workflow_runs')) return run;
      if (sql.startsWith('SELECT status FROM agentic_workflow_runs')) return { status: 'running' };
      if (sql.startsWith('SELECT id,status,is_workspace_admin')) return { id: actor.id, status: 'active' };
      if (sql.startsWith('SELECT request_hash,receipt')) return receipts.get(args[2]);
      if (sql.startsWith('SELECT receipt FROM workflow_draft_acceptances')) return { receipt: { id: `manual-${args[2]}` } };
      return null;
    },
    run: async (...args) => {
      if (sql.startsWith('INSERT INTO workflow_draft_acceptances')) receipts.set(args[3], { request_hash: args[7], receipt: args[8] });
    }
  }));
  const requests = { run, node: { id: 'build' }, user: actor };
  const result = await publication.publishNodeArtifacts(requests);
  assert.equal(result.status, 'saved');
  assert.equal(result.automation_cases_saved, 2);
  assert.deepEqual(saved.map(item => item.manual_test_case_ids), [['manual-0'], ['manual-1']]);
  assert.ok(saved.every(item => item.review_status === 'pending' && item.status === 'draft'));
  assert.deepEqual(result.receipts.map(item => item.build_verification_status), ['live_validation_blocked', 'isolated_verification_unsupported']);
  assert.ok(result.receipts.every(item => item.verification_status === 'unverified' && item.requires_test_run));
  const { terminalSummary } = require('../../backend/services/agenticWorkflowExecution.service')._internals;
  const snapshot = { output: { verification: { status: 'needs_input' }, library_publication: result } };
  assert.match(terminalSummary(run, 'needs_review', [snapshot], 'Finished'), /Complete scripts await Test Engine verification/);
  assert.doesNotMatch(terminalSummary(run, 'needs_review', [snapshot], 'Finished'), /Additional automation inputs/);
  const repeated = await publication.publishNodeArtifacts(requests);
  assert.ok(repeated.receipts.every(item => item.reused));
  assert.equal(saved.length, 2);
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
