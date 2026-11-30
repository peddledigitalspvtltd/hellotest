const { routeEnabled } = require("../runtime/serviceProfile");
const db = require("../db");
const obsDb = require("../obsDb");
const { boundedInteger } = require("../db/poolConfig");

const hasInteractiveCapacity = (database) => {
  const stats = database.getPoolStats();
  return stats.waiting === 0 && stats.active < Math.max(1, stats.max - 1);
};
const workerLoaders = [
  ["platform", () => require("@hellotest/platform/backend/workers")],
  ["agentic", () => require("@hellotest/agentic/backend/workers")],
  ["testing", () => require("@hellotest/testing/backend/workers")],
  ["ai", () => require("@hellotest/ai/backend/workers")],
  ["integration", () => require("@hellotest/integration/backend/workers")],
  ["knowledge", () => require("@hellotest/knowledge/backend/workers")],
  ["automation", () => require("@hellotest/automation/backend/workers")]
];

module.exports = async function backgroundTasksPlugin(fastify) {
  const timers = new Set();
  const inFlight = new Set();
  const maxConcurrent = boundedInteger(process.env.BACKGROUND_TASK_CONCURRENCY, 2, { min: 1, max: 8 });
  let acceptingWork = true;

  const registerRecurringTask = ({ intervalMs, label, run, runImmediately = true }) => {
    let running = false;
    let backoff = 0;
    let lastDeferredLog = 0;
    const guardedRun = async () => {
      if (running || !acceptingWork) return;
      if (inFlight.size >= maxConcurrent || ![db, obsDb].every(hasInteractiveCapacity)) {
        backoff = Math.min(backoff + 1, 3);
        if (Date.now() - lastDeferredLog >= 60_000) {
          lastDeferredLog = Date.now();
          fastify.log.debug({ task: label, in_flight: inFlight.size, main: db.getPoolStats(), execution: obsDb.getPoolStats() },
            "Background work deferred to preserve interactive capacity");
        }
        return;
      }
      running = true;
      const operation = Promise.resolve()
        .then(run)
        .then(() => { backoff = 0; })
        .catch((error) => {
          backoff = Math.min(backoff + 1, 3);
          fastify.log.error(error, label);
        })
        .finally(() => {
          running = false;
          inFlight.delete(operation);
        });
      inFlight.add(operation);
      return operation;
    };

    const scheduleNext = (immediate = false) => {
      if (!acceptingWork) return;
      const extraDelay = Math.min(60_000, intervalMs * (2 ** backoff - 1));
      const jitter = Math.round(Math.random() * Math.min(1_500, intervalMs / 5));
      const timer = setTimeout(async () => {
        timers.delete(timer);
        await guardedRun();
        scheduleNext();
      }, immediate ? 0 : intervalMs + extraDelay + jitter);
      timer.unref?.();
      timers.add(timer);
    };

    fastify.addHook("onReady", async () => { scheduleNext(runImmediately); });
  };

  const workers = workerLoaders.filter(([owner]) => routeEnabled({ service: owner }))
    .map(([, load]) => load()());
  for (const worker of workers) for (const task of worker.tasks) registerRecurringTask(task);

  fastify.addHook("onClose", async () => {
    acceptingWork = false;
    await Promise.allSettled(workers.map((worker) => worker.close()));
    for (const timer of timers) {
      clearTimeout(timer);
    }

    timers.clear();
    await Promise.allSettled([...inFlight]);
  });
};
