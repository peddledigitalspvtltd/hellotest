const test = require('node:test');
const assert = require('node:assert/strict');
const runtime = require('../../backend/services/agenticWorkflowExecution.service')._internals;
const checkpoints = require('../../backend/workflows/sprintLoopCheckpoint');
const { digest } = require('../../backend/workflows/nodeReceipts');
const { plan } = require('../../backend/workflows/resumePlan');
const events = require('../../backend/workflows/runtimeEvents');
const registry = require('../../backend/workflows/nodeRegistry');

const request = { id: 'request', data: { kind: 'trigger' } };
const loop = { id: 'each-story', data: { kind: 'loop', loopAction: 'workflow', loopSourceKey: 'input.items', loopBatchSize: 1, loopMaxIterations: 10 } };
const generate = { id: 'generate', data: { kind: 'artifactTask', artifactTask: 'test-case-generation' } };
const finish = { id: 'finish', data: { kind: 'output' } };
const items = Array.from({ length: 5 }, (_, index) => ({ story_id: `story-${index + 1}`, story_revision: `revision-${index + 1}` }));
const definition = {
  nodes: [request, loop, generate, finish], execution_order: [request.id, loop.id, generate.id, finish.id],
  edges: [{ source: request.id, target: loop.id }, { source: loop.id, target: generate.id, sourceHandle: 'loop' },
    { source: generate.id, target: loop.id, targetHandle: 'continue' }, { source: loop.id, target: finish.id, sourceHandle: 'done' }],
  runtime_contract: { orchestrator: 'temporal', sprint_checkpoints: 1 },
  settings: { template_id: 'sprint-automator', library_publication_mode: 'automatic' }
};
const initialRun = id => ({ id, status: 'running', project_id: 'project', input_payload: { items }, output_payload: {}, workflow_snapshot: definition,
  node_results: definition.nodes.map(node => ({ node_id: node.id, node_type: node.data.kind, node_name: node.id,
    status: node.id === request.id ? 'completed' : 'queued', attempts: 0, logs: [], ...(node.id === request.id ? { output: { request: { items } } } : {}) })) });
const receipt = (result, state = 'recorded') => ({ node_id: result.node_id, state, result, result_hash: digest(result), request_hash: 'request-hash' });

test('resume skips three committed Stories after a fourth-Story pool failure and retains their Library receipts', async t => {
  t.mock.method(require('@hellotest/platform/backend/services/permission.service'), 'hasPermission', async () => true);
  t.mock.method(require('@hellotest/platform/backend/services/featureFlag.service'), 'areEnabled', async () => true);
  const generated = [], published = [];
  let interrupted = true;
  t.mock.method(registry.get('artifactTask').implementation, 'execute', async ({ run }) => {
    if (interrupted && run.loop_item.story_id === items[3].story_id) throw new Error('timeout exceeded when trying to connect');
    generated.push(run.loop_item.story_id);
    return { __workflow_result: { output: { data: [run.loop_item] }, context: { data: [run.loop_item] } } };
  });
  t.mock.method(runtime.store, 'mergePublication', async () => {});
  t.mock.method(require('../../backend/workflows/acceptDraft'), 'publishNodeArtifacts', async ({ run, node }) => {
    const storyId = run.loop_item.story_id;
    assert.ok(!published.some(row => row.story_id === storyId), `Duplicate ${storyId} publication`);
    const saved = { id: `case-for-${storyId}`, story_id: storyId, kind: 'manual', saved: true };
    published.push({ node_id: node.id, story_id: storyId, request_hash: `${storyId}-hash`, receipt: saved });
    return { status: 'saved', receipts: [saved] };
  });
  const source = initialRun('source');
  let signedLoop;
  source.save_sprint_checkpoint = async (_id, result, bodyResults) => {
    const snapshot = JSON.parse(JSON.stringify({ ...result, body_results: bodyResults }));
    signedLoop = receipt(snapshot, 'in_flight');
  };
  const signal = new AbortController().signal, user = { id: 'operator' };
  await assert.rejects(runtime.runStep(source, loop, user, signal, async () => {}), error => {
    const diagnostic = events.failureInfo(error);
    assert.equal(diagnostic.code, 'WORKFLOW_DATABASE_UNAVAILABLE');
    assert.equal(diagnostic.origin.node_id, generate.id);
    assert.deepEqual(diagnostic.origin.iteration_path, [loop.id, 3]);
    return true;
  });
  source.status = 'interrupted';
  const rows = [receipt(source.node_results[0]), signedLoop];
  const resumePlan = plan(source, loop.id, rows, [], published);
  assert.equal(resumePlan.sprint_loop_receipt.stories_reused, 3);
  assert.deepEqual(resumePlan.reused_publication_ids, published.map(row => row.receipt.id));
  assert.deepEqual(resumePlan.reconciliation_required, []);
  assert.ok(plan(source, loop.id, rows, [], [...published, { node_id: generate.id, story_id: items[3].story_id,
    request_hash: 'partial-write', receipt: { saved: true, id: 'partial-fourth' } }]).reconciliation_required.length);
  assert.equal(checkpoints.verifiedCheckpoint({ ...signedLoop, result_hash: 'corrupt' }), null);

  interrupted = false;
  const resumed = initialRun('resumed');
  resumed.resume_sprint_loop = signedLoop.result;
  await runtime.runStep(resumed, loop, user, signal, async () => {});
  assert.deepEqual(generated, items.map(item => item.story_id));
  assert.deepEqual(published.map(row => row.receipt.id), items.map(item => `case-for-${item.story_id}`));
  assert.deepEqual(resumed.node_results.find(result => result.node_id === loop.id).output.data, items);
  assert.equal(resumed.node_results.find(result => result.node_id === generate.id).iterations.length, 5);
});

test('the workflow progress projection retries database availability errors with known outcomes', async () => {
  let writes = 0;
  assert.equal(await runtime.persistProgress(async () => {
    if (++writes === 1) throw Object.assign(new Error('Database unavailable'), { code: '57P03' });
    return 'recorded';
  }), 'recorded');
  assert.equal(writes, 2);
  await assert.rejects(runtime.persistProgress(async () => { throw Object.assign(new Error('validation issue'), { code: '23514' }); }), { code: '23514' });
  let uncertainWrites = 0;
  await assert.rejects(runtime.persistProgress(async () => {
    uncertainWrites++;
    throw Object.assign(new Error('Lost database acknowledgement.'), { code: '08006', transactionOutcomeUnknown: true });
  }), { code: '08006' });
  assert.equal(uncertainWrites, 1);
});

test('run access retries a transient database acquisition and still checks current permissions', async t => {
  const permissions = require('@hellotest/platform/backend/services/permission.service');
  const flags = require('@hellotest/platform/backend/services/featureFlag.service');
  let reads = 0;
  t.mock.method(permissions, 'hasPermission', async () => {
    if (++reads === 1) throw new Error('timeout exceeded when trying to connect');
    return false;
  });
  const featureCheck = t.mock.method(flags, 'areEnabled', async () => true);
  await assert.rejects(runtime.requireRunAccess({ id: 'operator' }, 'project'), { statusCode: 403 });
  assert.equal(reads, 2);
  assert.equal(featureCheck.mock.callCount(), 0);
});
