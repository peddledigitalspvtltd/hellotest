const { digest } = require('./nodeReceipts');
const { isAutomaticSprintPublication } = require('./sprintPipeline');

const safeReviewTasks = new Set(['story-assurance', 'test-case-generation', 'test-case-assurance', 'test-data-generator']);

function supports(snapshot, loop, body) {
  if (snapshot?.runtime_contract?.sprint_checkpoints !== 1 || !isAutomaticSprintPublication(snapshot.settings)
    || loop?.id !== 'each-story' || loop.data.kind !== 'loop' || loop.data.loopAction !== 'workflow') return false;
  return body.every(({ data }) => {
    if (data.kind === 'loop') return data.loopAction === 'workflow';
    if (data.kind !== 'artifactTask') return false;
    if (safeReviewTasks.has(data.artifactTask)) return true;
    if (data.artifactTask !== 'automation-engineer') return false;
    const inputs = require('./automationNodeInputs');
    if (inputs.manualCaseSource(data)) return false;
    const options = inputs.validateNodeOptions(data);
    return options.browserMode !== 'perform_steps' && options.requestedVerification === 'generate_only';
  });
}

function verifiedCheckpoint(row) {
  const result = row?.result, checkpoint = result?.sprint_loop_checkpoint;
  if (!checkpoint || checkpoint.version !== 1 || digest(result) !== row.result_hash || result.node_id !== row.node_id) return null;
  if (!Number.isInteger(checkpoint.next_batch) || checkpoint.next_batch < 1 || checkpoint.next_batch > 100
    || !Array.isArray(checkpoint.completed_story_ids) || checkpoint.completed_story_ids.length > 100
    || !checkpoint.completed_story_ids.every(id => typeof id === 'string' && id && id.length <= 255)
    || !Array.isArray(checkpoint.data) || !Array.isArray(checkpoint.paired_items) || !Array.isArray(checkpoint.iteration_failures)
    || !Number.isSafeInteger(checkpoint.usage?.batches) || checkpoint.usage.batches < checkpoint.next_batch
    || !Number.isSafeInteger(checkpoint.usage?.node_executions) || checkpoint.usage.node_executions < 0
    || !Array.isArray(result.body_results)
    || !/^[a-f0-9]{64}$/.test(checkpoint.input_hash)) return null;
  return checkpoint;
}

function completedHistory(result, ownerId, nextBatch) {
  const iterations = (result.iterations || []).filter(item => item.iteration_path?.[0] === ownerId
    && Number.isInteger(item.iteration_path[1]) && item.iteration_path[1] < nextBatch);
  return iterations.length ? { ...iterations.at(-1), iterations } : null;
}

module.exports = { supports, verifiedCheckpoint, completedHistory };
