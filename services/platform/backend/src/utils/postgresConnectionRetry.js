const { setTimeout: delay } = require('node:timers/promises');

const transientCodes = new Set(['08001', '08003', '08006', '53300', '57P01', '57P03']);

function isPostgresConnectionFailure(failure) {
  return (!failure?.dependency || failure.dependency === 'postgres')
    && (transientCodes.has(failure?.code)
      || /timeout exceeded when trying to connect|Connection terminated due to connection timeout/i.test(failure?.message || ''));
}

// The caller must supply a read or an idempotent operation with known effects.
async function withPostgresConnectionRetry(operation, signal, retryDelays = [150, 300]) {
  for (let attempt = 0;; attempt++) {
    signal?.throwIfAborted();
    try { return await operation(); }
    catch (failure) {
      const wait = retryDelays[attempt];
      if (wait === undefined || failure?.outcome_unknown || failure?.transactionOutcomeUnknown || !isPostgresConnectionFailure(failure)) throw failure;
      await delay(wait, undefined, { signal });
    }
  }
}

module.exports = { isPostgresConnectionFailure, withPostgresConnectionRetry };
