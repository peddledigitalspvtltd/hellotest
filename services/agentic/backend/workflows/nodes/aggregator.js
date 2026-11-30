const graphContract = require('@hellotest/platform/backend/src/utils/agenticWorkflowGraph');
const scheduling = require('../workflowScheduling');
const mergeOperations = require('../mergeOperations');
const { appendInputs, mergeInputs } = require('./shared/values');
const { collectReviews, reviewSource } = require('./shared/reviewContext');

async function execute({ run, node, sources }) {
  const ancestors = new Set();
  const bodies = graphContract.loopBodies(run.workflow_snapshot.nodes, run.workflow_snapshot.edges);
  const visit = id => {
    for (const edge of run.workflow_snapshot.edges.filter(item => item.target === id && !scheduling.isReturn(item))) {
      if (!ancestors.has(edge.source)) { ancestors.add(edge.source); visit(edge.source); }
    }
    for (const child of bodies[id] || []) if (!ancestors.has(child)) { ancestors.add(child); visit(child); }
  };
  visit(node.id);
  if (['combinePosition', 'combineMatching', 'combineAll'].includes(node.data?.mergeMode) && sources.some(source => source.execution_context)) {
    const message = 'Generic field joins cannot combine revision-bound native artifact checkpoints. Use Append, Combine fields or Choose input for native Story branches.';
    throw Object.assign(new Error(message), { statusCode: 422, publicMessage: message });
  }
  return {
    ...mergeOperations.execute(node.data || {}, sources, { appendInputs, mergeInputs }),
    reviews: collectReviews(run.node_results.filter(item => ancestors.has(item.node_id) && reviewSource(item))),
    sources: sources.map(mergeOperations.inputReceipt),
    requires_human_review: true
  };
}

module.exports = require('./definition')('aggregator', {
  acceptsMergePolicy: true,
  validate: (node, context = {}) => mergeOperations.validate(node.data || {}, context.incomingCount || 0, context.incoming?.map(edge => edge.targetHandle)),
  execute
});
