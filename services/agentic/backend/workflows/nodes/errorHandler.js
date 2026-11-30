
function validate(node) {
  return Number(node.data?.retryCount) > 0 ? ['The Error handler records routed failures. Set retries to zero.'] : [];
}
async function execute({ sources }) {
  return {
    data: sources.map(source => ({
      node_id: source.node_id,
      status: source.status,
      error: source.error || null,
      error_details: source.error_details || null,
      input: source.input?.input ?? null,
      attempts: source.attempts || 0
    })),
    recovery_status: 'failure_routed',
    // Retain the field used by saved downstream mappings.
    recovered: true
  };
}

module.exports = require('./definition')('errorHandler', {
  validateConnections(_node, { incoming, nodes }) {
    return incoming.some(edge => nodes.find(parent => parent.id === edge.source)?.data?.onError !== 'errorOutput')
      ? ['Set each connected parent to Route to error handler.'] : [];
  },
  validate,
  execute
});
