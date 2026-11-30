const { AsyncLocalStorage } = require('node:async_hooks');

function createQueuedExecutionTelemetry({ runOutsideTransactions, emitHierarchy }) {
  const scope = new AsyncLocalStorage();
  const deliveries = new Map();

  // One active send and the latest pending event per Run. Durable step and
  // case receipts stay in the caller's transaction.
  const deliver = payload => {
    const executionId = payload.execution_id;
    const existing = deliveries.get(executionId);
    if (existing) { existing.pending = payload; return; }

    const state = { pending: payload };
    deliveries.set(executionId, state);
    const send = async () => {
      try {
        while (state.pending) {
          const next = state.pending;
          state.pending = null;
          try { await emitHierarchy(next); }
          catch { /* Best-effort delivery cannot change a committed receipt. */ }
        }
      } finally { deliveries.delete(executionId); }
    };
    void Promise.resolve().then(() => runOutsideTransactions(send)).catch(() => {});
  };

  const withCommittedQueuedTelemetry = operation => async (...args) => {
    if (scope.getStore()) return operation(...args);
    const pending = [];
    const receipt = await scope.run(pending, () => operation(...args));
    for (const payload of pending) deliver(payload);
    return receipt;
  };
  const queueCommittedTelemetry = payload => { scope.getStore()?.push(payload); };

  return { withCommittedQueuedTelemetry, queueCommittedTelemetry };
}

module.exports = { createQueuedExecutionTelemetry };
