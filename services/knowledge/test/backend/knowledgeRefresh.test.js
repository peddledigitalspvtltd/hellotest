const test = require("node:test");
const assert = require("node:assert/strict");
const db = require("../../../platform/backend/src/db");
const permissions = require("../../../platform/backend/services/permission.service");
const flags = require("../../../platform/backend/services/featureFlag.service");
const rag = require("../../backend/services/knowledgeRag.service");
const refresh = require("../../backend/services/knowledgeRefresh.service");

// A scripted database: each statement kind is answered from the options, and every write is recorded.
function setup(t, options = {}) {
  const writes = [], enqueued = [], checked = [];
  const row = { project_id: "p", created_by: null, enabled: true, requested: false, interval_ms: 1800000, cursor: options.cursor || "", last_result: options.lastResult || {} };
  const records = options.records || [
    { kind: "requirement", id: "unchanged", cursor: "requirement:unchanged" },
    { kind: "test_case", id: "new", cursor: "test_case:new" },
    { kind: "bug", id: "changed", cursor: "bug:changed" },
  ];
  const states = options.states || [
    { kind: "requirement", id: "unchanged", status: "ready", healthy: true },
    { kind: "bug", id: "changed", status: "ready", healthy: true },
  ];
  t.mock.method(db, "transaction", (task) => () => task());
  t.mock.method(db, "prepare", (sql) => ({
    get: async () => sql.includes("FROM ai_knowledge_refresh WHERE (enabled")
      ? (options.noDue ? undefined : row)
      : sql.includes("FROM ai_knowledge_native_outbox WHERE project_id")
        ? { count: options.backlog || 0 }
        : undefined,
    all: async (...args) => {
      if (sql.includes("INSERT INTO ai_knowledge_native_outbox")) { enqueued.push(args); return args[1].filter((item) => !options.alreadyQueued?.includes(item.id)); }
      if (sql.includes("FROM ai_knowledge_sources sources")) return states;
      if (sql.includes("INSERT INTO ai_knowledge_refresh")) return options.created || [];
      if (sql.includes("WITH records AS")) { assert.match(sql, /WHERE project_id = \?/); return records; }
      return [];
    },
    run: async (...args) => { writes.push({ sql, args }); },
  }));
  t.mock.method(rag, "isApplicationRecordIndexed", async (project, kind, id) => {
    checked.push({ project, kind, id });
    if (options.gone?.includes(id)) throw Object.assign(new Error("gone"), { statusCode: 404 });
    return id === "unchanged";
  });
  return { writes, enqueued, checked, row };
}
const lastUpdate = (writes) => writes.filter((write) => write.sql.includes("UPDATE ai_knowledge_refresh SET cursor")).at(-1);

test("the sweep queues missing, changed and unhealthy records through the outbox and leaves current ones alone", async (t) => {
  const { enqueued, writes, checked } = setup(t);
  const result = await refresh.processDue();
  assert.equal(result.scanned, 3);
  assert.equal(result.unchanged, 1);
  assert.equal(result.missing, 1, "a record with no index at all is queued");
  assert.equal(result.stale, 1, "a record whose snapshot fingerprint differs is queued");
  assert.equal(result.queued, 2);
  assert.deepEqual(enqueued[0][1], [{ kind: "test_case", id: "new" }, { kind: "bug", id: "changed" }]);
  assert.equal(enqueued[0][0], "p");
  assert.deepEqual(checked.map((item) => item.id), ["unchanged", "changed"], "a missing record is queued without loading it");
  assert.deepEqual(result.by_kind.test_case, { scanned: 1, queued: 1 });
  const update = lastUpdate(writes);
  assert.equal(update.args[0], "", "the cycle finished, so the cursor resets");
  assert.equal(update.args[2], "completed");
  assert.equal(update.args[5], 1800000, "the next cycle is one interval away");
});

test("a project whose index exists but is not ready is repaired, and archived sources stay archived", async (t) => {
  const { enqueued } = setup(t, {
    records: [{ kind: "test_case", id: "unready", cursor: "test_case:unready" }, { kind: "bug", id: "archived", cursor: "bug:archived" }],
    states: [{ kind: "test_case", id: "unready", status: "ready", healthy: false }, { kind: "bug", id: "archived", status: "archived", healthy: false }],
  });
  const result = await refresh.processDue();
  assert.equal(result.repaired, 1);
  assert.equal(result.unchanged, 1);
  assert.deepEqual(enqueued[0][1], [{ kind: "test_case", id: "unready" }]);
});

test("records already waiting in the outbox count as pending, and a record deleted mid-scan is left to archiving", async (t) => {
  const { enqueued } = setup(t, { alreadyQueued: ["new"], gone: ["changed"] });
  const result = await refresh.processDue();
  assert.equal(result.deleted, 1);
  assert.equal(result.queued, 0);
  assert.equal(result.pending, 1);
  assert.deepEqual(enqueued[0][1], [{ kind: "test_case", id: "new" }]);
});

test("a long outbox backlog applies backpressure before any record is read", async (t) => {
  const { enqueued, checked, writes } = setup(t, { backlog: refresh._internals.OUTBOX_BACKLOG_LIMIT });
  const result = await refresh.processDue();
  assert.equal(result.status, "waiting");
  assert.equal(enqueued.length, 0);
  assert.equal(checked.length, 0);
  assert.match(writes[0].sql, /status = 'waiting'/);
});

test("a full batch keeps the cursor and the manual request flag so the scan continues", async (t) => {
  const records = Array.from({ length: refresh._internals.BATCH_SIZE }, (_, index) => ({ kind: "bug", id: `b${index}`, cursor: `bug:b${index}` }));
  const { writes, row } = setup(t, { records, states: records.map((r) => ({ kind: r.kind, id: r.id, status: "ready", healthy: true })) });
  row.requested = true;
  const result = await refresh.processDue();
  assert.equal(result.more, true);
  const update = lastUpdate(writes);
  assert.equal(update.args[0], records.at(-1).cursor);
  assert.equal(update.args[1], true, "a manual request keeps going even for a paused project");
  assert.equal(update.args[2], "scanning");
});

test("nothing is due returns quietly", async (t) => {
  setup(t, { noDue: true });
  assert.equal(await refresh.processDue(), null);
});

test("every native kind is swept, in an order that does not depend on the database locale", () => {
  const { RECORDS_SQL, parseCursor, NATIVE_KINDS } = refresh._internals;
  for (const kind of NATIVE_KINDS) assert.match(RECORDS_SQL, new RegExp(`'${kind}'`), `${kind} is part of the sweep`);
  // Regression: comparing the joined text 'kind:id' under en_US collation ranked 'execution:' after 'execution_result:'
  // and skipped every run result.
  assert.match(RECORDS_SQL, /\(kind COLLATE "C", id COLLATE "C"\) > \(\?, \?\)/);
  assert.deepEqual(parseCursor(""), ["", ""]);
  assert.deepEqual(parseCursor("execution_result:abc:def"), ["execution_result", "abc:def"]);
});

test("every project gets a schedule without anyone opting in", async (t) => {
  const { writes } = setup(t, { created: [{ project_id: "a" }, { project_id: "b" }] });
  assert.equal(await refresh.ensureSchedules({ force: true }), 2);
  assert.equal(refresh.DEFAULT_INTERVAL_MS, 30 * 60 * 1000);
  assert.equal(writes.length, 0);
  assert.equal((await refresh.get("none")).enabled, true, "an unconfigured project reads as automatic");
});

test("the Knowledge worker runs the sweep and recovers on start instead of waiting a day", () => {
  const tasks = require("../../backend/workers")().tasks;
  const sweep = tasks.find((task) => task.label === "Unable to refresh project knowledge");
  assert.ok(sweep, "the sweep must be registered; dropping it silently disabled Refresh now and the schedule");
  assert.equal(sweep.runImmediately, true);
  for (const label of ["Unable to reconcile deleted Knowledge source records", "Unable to queue missing native Knowledge indexes"]) {
    const task = tasks.find((item) => item.label === label);
    assert.equal(task.runImmediately, true, `${label} runs at start`);
    assert.ok(task.intervalMs <= 30 * 60 * 1000, `${label} runs at least every 30 minutes`);
  }
});

test("refresh intervals are validated and denied writes never reach the database", async (t) => {
  for (const ms of [0, -1, 300, 5000, 59999, 86400001, "NaN", 60000.5]) assert.throws(() => refresh._internals.interval(ms), /interval/);
  assert.equal(refresh._internals.interval("300000"), 300000);
  const { writes } = setup(t);
  t.mock.method(permissions, "hasPermission", async () => false);
  t.mock.method(flags, "areEnabled", async () => true);
  t.mock.method(db, "prepare", (sql) => ({ get: async () => (sql.includes("FROM users") ? { id: "u" } : undefined), run: async (...args) => { writes.push({ sql, args }); } }));
  await assert.rejects(refresh.request("p", { id: "u" }), { statusCode: 403 });
  await assert.rejects(refresh.configure("p", { enabled: true, interval_ms: 60000 }, { id: "u" }), { statusCode: 403 });
  assert.equal(writes.length, 0);
});

test("a suspended or deleted person cannot start or configure a sweep", async (t) => {
  t.mock.method(db, "prepare", (sql) => ({ get: async () => (sql.includes("FROM users") ? undefined : { count: 0 }), run: async () => assert.fail("no write expected") }));
  t.mock.method(permissions, "hasPermission", () => assert.fail("An inactive administrator must not enter the admin permission fast path."));
  await assert.rejects(refresh.configure("p", { enabled: true, interval_ms: 60000 }, { id: "u", is_workspace_admin: true }), { statusCode: 403 });
  await assert.rejects(refresh.request("p", { id: "u", is_workspace_admin: true }), { statusCode: 403 });
});

test("archived sources remain archived and child-content fingerprints detect changes", async (t) => {
  let metadata = null;
  t.mock.method(db, "prepare", (sql) => ({
    get: async () => {
      if (sql.includes("FROM ai_knowledge_sources s")) return metadata;
      if (sql.includes("FROM requirements WHERE"))
        return {
          id: "s",
          title: "Story",
          description: "Changed",
          updated_at: "2026-01-01",
        };
      throw new Error(sql);
    },
    all: async () => [],
  }));
  assert.equal(
    await rag.isApplicationRecordIndexed("p", "requirement", "s"),
    false,
  );
  metadata = { extraction_status: "archived" };
  assert.equal(
    await rag.isApplicationRecordIndexed("p", "requirement", "s"),
    true,
  );
  const record = await rag._internals.loadApplicationRecord(
    "p",
    "requirement",
    "s",
  );
  metadata = {
    extraction_status: "ready",
    metadata: {
      snapshot_fingerprint:
        rag._internals.applicationSnapshotFingerprint(record),
    },
  };
  assert.equal(
    await rag.isApplicationRecordIndexed("p", "requirement", "s"),
    true,
  );
  metadata.metadata.snapshot_fingerprint = "old-child-content";
  assert.equal(
    await rag.isApplicationRecordIndexed("p", "requirement", "s"),
    false,
  );
});

test("acceptance-criteria-only Story changes invalidate the indexed snapshot without copying other additional fields", async (t) => {
  let criteria = ['An approved invoice records its approver.'];
  let saved;
  const queries=[];
  t.mock.method(db,"prepare",sql=>({
    get:async()=>{
      queries.push(sql);
      if(sql.includes('FROM ai_knowledge_sources s'))return saved;
      if(sql.includes('FROM requirements WHERE'))return {id:'story',title:'Approve invoice',description:'Invoice approval.',acceptance_criteria:criteria,updated_at:'unchanged-parent-time'};
      throw new Error(sql);
    },all:async()=>[]
  }));
  const record=await rag._internals.loadApplicationRecord('p','requirement','story');
  assert.match(record.content,/Acceptance criteria:\n1\. An approved invoice records its approver\./);
  saved={extraction_status:'ready',metadata:{snapshot_fingerprint:rag._internals.applicationSnapshotFingerprint(record)}};
  assert.equal(await rag.isApplicationRecordIndexed('p','requirement','story'),true);
  criteria=['An approved invoice records its approver and approval timestamp.'];
  assert.equal(await rag.isApplicationRecordIndexed('p','requirement','story'),false);
  const sql=queries.find(value=>value.includes('FROM requirements WHERE'));
  assert.match(sql,/additional_fields->'acceptance_criteria' AS acceptance_criteria/);
  assert.doesNotMatch(sql,/, additional_fields,/,'Only the product criteria are projected, not arbitrary private or administrative fields.');
});

test("native source reuse compares immutable snapshot fingerprints even when passage text is unchanged",()=>{
  const input={existing:{extraction_status:'ready',checksum_sha256:'same-content'},readyDocument:{checksum_sha256:'same-content',metadata:{snapshot_fingerprint:'old-native-snapshot'}},
    contentHash:'same-content',documentHash:'same-content',snapshotFingerprint:'new-native-snapshot'};
  assert.equal(rag._internals.canReuseSourceVersion(input),false,'Changed child/context metadata requires a complete new immutable revision instead of endless refresh/reuse.');
  input.readyDocument.metadata.snapshot_fingerprint=input.snapshotFingerprint;
  assert.equal(rag._internals.canReuseSourceVersion(input),true);
});
