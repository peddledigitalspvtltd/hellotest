// Project context sweep: keeps every project's Knowledge index complete and current.
//
// Native changes already reach the index through the transactional outbox (database triggers). The sweep is the safety
// net behind it, and it is how records that predate the triggers, missed an event, or were indexed by an older serializer
// catch up. For every project, on a schedule and on demand, it walks all native record kinds (stories, test cases, test
// runs and their results, defects, suites, modules, releases, sprints) in bounded batches, compares each record with the
// fingerprint of its indexed snapshot, and queues what is missing, unhealthy or changed.
//
// Indexing itself is unchanged: queued records go through the same outbox worker that handles live edits, so leases,
// retries, fairness between projects, redaction, access bindings and graph projection all apply. Source access is decided
// when evidence is read (required_permission), not when it is indexed, so the sweep needs no per-user identity and keeps
// working when the person who configured it leaves.
//
// Schedule state lives in ai_knowledge_refresh, one row per project. A row is created for every project automatically
// (enabled, every 30 minutes by default). Managers can pause a project, change its interval, or run it now.
const db = require("@hellotest/platform/backend/src/db");
const permissions = require("@hellotest/platform/backend/services/permission.service");
const flags = require("@hellotest/platform/backend/services/featureFlag.service");
const rag = require("./knowledgeRag.service");
const { NATIVE_KINDS } = require("./knowledgeOntology");

const bounded = (name, fallback, min, max) => {
  const value = Number.parseInt(process.env[name] || "", 10);
  return Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : fallback;
};
const MIN_INTERVAL_MS = 60_000;
const MAX_INTERVAL_MS = 86400000;
const DEFAULT_INTERVAL_MS = bounded("KNOWLEDGE_CONTEXT_REFRESH_INTERVAL_MS", 30 * 60 * 1000, 60_000, MAX_INTERVAL_MS);
const BATCH_SIZE = bounded("KNOWLEDGE_CONTEXT_REFRESH_BATCH_SIZE", 60, 5, 200);
// The outbox worker drains a few records per tick. Queueing far beyond that only lengthens the line.
const OUTBOX_BACKLOG_LIMIT = BATCH_SIZE * 5;
const BETWEEN_BATCHES_MS = 3000;
const BACKLOG_WAIT_MS = 15000;
// A record that failed indexing is retried by a later sweep, but not on every pass.
const FAILED_RETRY_AFTER = "6 hours";

const fail = (message, statusCode = 400) => Object.assign(new Error(message), { statusCode, publicMessage: message });
const defaults = (projectId) => ({
  project_id: projectId,
  enabled: true,
  interval_ms: DEFAULT_INTERVAL_MS,
  status: "idle",
  requested: false,
  last_result: {},
  last_error: null,
});
const get = async (projectId) =>
  (await db
    .prepare(
      "SELECT project_id, enabled, interval_ms, status, requested, next_at, last_started_at, last_completed_at, last_result, last_error FROM ai_knowledge_refresh WHERE project_id = ?",
    )
    .get(projectId)) || defaults(projectId);

async function authorize(user, projectId) {
  // Only people who configure or start a sweep are checked; the sweep itself runs as the Knowledge service.
  const actor = user?.id ? await db.prepare("SELECT id, is_workspace_admin FROM users WHERE id = ? AND status = 'active'").get(user.id) : null;
  if (!actor || !(await permissions.hasPermission(actor, "knowledge.manage", projectId))) throw fail("Permission required: knowledge.manage", 403);
  if (!(await flags.areEnabled(flags.getFeatureKeysForPermission("knowledge.manage"), { user: actor }))) throw fail("Knowledge Repo is disabled.", 403);
  return actor;
}
const interval = (value) => {
  const ms = Number(value);
  if (!Number.isInteger(ms) || ms < MIN_INTERVAL_MS || ms > MAX_INTERVAL_MS)
    throw fail(`Refresh interval must be ${MIN_INTERVAL_MS}–${MAX_INTERVAL_MS} milliseconds.`);
  return ms;
};

async function configure(projectId, input, user) {
  await authorize(user, projectId);
  if (typeof input.enabled !== "boolean") throw fail("Choose whether automatic refresh is enabled.");
  const ms = interval(input.interval_ms);
  await db
    .prepare(
      `INSERT INTO ai_knowledge_refresh(project_id, enabled, interval_ms, created_by, next_at)
    VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP) ON CONFLICT(project_id) DO UPDATE SET
    enabled = EXCLUDED.enabled, interval_ms = EXCLUDED.interval_ms, created_by = EXCLUDED.created_by,
    next_at = CURRENT_TIMESTAMP, last_error = NULL, updated_at = CURRENT_TIMESTAMP`,
    )
    .run(projectId, input.enabled, ms, user.id);
  return get(projectId);
}

async function request(projectId, user) {
  await authorize(user, projectId);
  await db
    .prepare(
      `INSERT INTO ai_knowledge_refresh(project_id, created_by, requested, status, next_at)
    VALUES (?, ?, TRUE, 'queued', CURRENT_TIMESTAMP) ON CONFLICT(project_id) DO UPDATE SET
    requested = TRUE, created_by = EXCLUDED.created_by,
    cursor = CASE WHEN ai_knowledge_refresh.requested THEN ai_knowledge_refresh.cursor ELSE '' END,
    last_result = CASE WHEN ai_knowledge_refresh.requested THEN ai_knowledge_refresh.last_result ELSE '{}'::jsonb END,
    status = 'queued', next_at = CURRENT_TIMESTAMP, last_error = NULL, updated_at = CURRENT_TIMESTAMP`,
    )
    .run(projectId, user.id);
  return get(projectId);
}

// Every project gets a schedule without anyone opting in. Rows already present, including a manager's pause or custom
// interval, are left alone.
let lastEnsured = 0;
async function ensureSchedules({ force = false } = {}) {
  if (!force && Date.now() - lastEnsured < 60_000) return 0;
  lastEnsured = Date.now();
  const created = await db
    .prepare(
      `INSERT INTO ai_knowledge_refresh(project_id, enabled, interval_ms, next_at)
    SELECT projects.id, TRUE, ?, CURRENT_TIMESTAMP FROM projects
    WHERE NOT EXISTS (SELECT 1 FROM ai_knowledge_refresh WHERE ai_knowledge_refresh.project_id = projects.id)
    ON CONFLICT (project_id) DO NOTHING RETURNING project_id`,
    )
    .all(DEFAULT_INTERVAL_MS);
  return created.length;
}

// All native kinds, in a stable order so a cursor can resume after a restart.
const RECORDS_SQL = `WITH records AS (
  SELECT 'requirement' AS kind, id, project_id FROM requirements
  UNION ALL SELECT 'test_case', c.id, a.project_id FROM test_cases c JOIN app_types a ON a.id = c.app_type_id
  UNION ALL SELECT 'bug', id, project_id FROM feedback
  UNION ALL SELECT 'execution', id, project_id FROM executions
  UNION ALL SELECT 'execution_result', r.id, e.project_id FROM execution_results r JOIN executions e ON e.id = r.execution_id
  UNION ALL SELECT 'test_suite', s.id, a.project_id FROM test_suites s JOIN app_types a ON a.id = s.app_type_id
  UNION ALL SELECT 'test_module', m.id, a.project_id FROM test_case_modules m JOIN app_types a ON a.id = m.app_type_id
  UNION ALL SELECT 'release', id, project_id FROM requirement_releases
  UNION ALL SELECT 'sprint', id, project_id FROM requirement_iterations
) SELECT kind, id, kind || ':' || id AS cursor FROM records
 WHERE project_id = ? AND (kind COLLATE "C", id COLLATE "C") > (?, ?) ORDER BY kind COLLATE "C", id COLLATE "C" LIMIT ?`;
// A cursor is "<kind>:<id>". Comparing the pair with a fixed collation keeps the order total: a locale-aware comparison of
// the joined text ranks 'execution:…' after 'execution_result:…', which silently skipped every run result.
const parseCursor = (cursor) => {
  const text = String(cursor || "");
  const split = text.indexOf(":");
  return split < 0 ? ["", ""] : [text.slice(0, split), text.slice(split + 1)];
};

// One query tells which records of the batch have an active, ready, current index. Archived sources are the owner's
// decision (or a deleted record) and stay archived.
const INDEX_STATE_SQL = `SELECT sources.source_kind AS kind, sources.source_ref_id AS id, sources.extraction_status AS status,
  EXISTS (SELECT 1 FROM ai_knowledge_documents documents
    JOIN ai_knowledge_index_states indexes ON indexes.document_id = documents.id AND indexes.project_id = documents.project_id
    WHERE documents.source_id = sources.id AND documents.is_active = TRUE AND indexes.is_current = TRUE AND indexes.required_indexes_ready = TRUE) AS healthy
  FROM ai_knowledge_sources sources
  WHERE sources.project_id = ? AND sources.source_ref_id IS NOT NULL
    AND (sources.source_kind, sources.source_ref_id) IN (SELECT kind, id FROM jsonb_to_recordset(?::jsonb) AS wanted(kind TEXT, id TEXT))`;

// Queued, running and recently failed work is left alone; a failure older than FAILED_RETRY_AFTER is retried, except
// when the database rejected the projection outright.
const ENQUEUE_SQL = `INSERT INTO ai_knowledge_native_outbox(source_kind, source_ref_id, project_id, action, status, next_attempt_at)
  SELECT wanted.kind, wanted.id, ?, 'upsert', 'queued', CURRENT_TIMESTAMP FROM jsonb_to_recordset(?::jsonb) AS wanted(kind TEXT, id TEXT)
  ON CONFLICT (source_kind, source_ref_id) DO UPDATE SET project_id = EXCLUDED.project_id, action = 'upsert',
    revision = ai_knowledge_native_outbox.revision + 1, status = 'queued', attempts = 0, next_attempt_at = CURRENT_TIMESTAMP,
    lease_owner = NULL, lease_expires_at = NULL, last_error_fingerprint = NULL, last_error_code = NULL, updated_at = CURRENT_TIMESTAMP
  WHERE ai_knowledge_native_outbox.status = 'failed'
    AND ai_knowledge_native_outbox.last_error_code IS DISTINCT FROM 'source_constraint_rejected'
    AND ai_knowledge_native_outbox.updated_at < CURRENT_TIMESTAMP - INTERVAL '${FAILED_RETRY_AFTER}'
  RETURNING source_kind AS kind, source_ref_id AS id`;

const emptyTotals = () => ({ scanned: 0, queued: 0, unchanged: 0, missing: 0, stale: 0, repaired: 0, pending: 0, deleted: 0, inaccessible: 0, by_kind: {} });
const kindTotals = (totals, kind) => (totals.by_kind[kind] ??= { scanned: 0, queued: 0 });

/** Classifies one record: unchanged, missing, repaired (index unhealthy), stale (content changed) or deleted. */
async function classify(projectId, record, indexed) {
  if (indexed?.status === "archived") return "unchanged";
  if (!indexed) return "missing";
  if (!indexed.healthy) return "repaired";
  try {
    return (await rag.isApplicationRecordIndexed(projectId, record.kind, record.id)) ? "unchanged" : "stale";
  } catch (error) {
    // The record was removed after the batch was read; archiving deleted records is the source lifecycle's job.
    if (error?.statusCode === 404) return "deleted";
    throw error;
  }
}

async function processDue() {
  await ensureSchedules();
  let projectId;
  try {
    return await db.transaction(async () => {
      const row = await db
        .prepare(
          `SELECT * FROM ai_knowledge_refresh WHERE (enabled OR requested)
      AND next_at <= CURRENT_TIMESTAMP ORDER BY requested DESC, next_at, project_id LIMIT 1 FOR UPDATE SKIP LOCKED`,
        )
        .get();
      if (!row) return null;
      projectId = row.project_id;
      // Backpressure: the outbox worker indexes a few records per tick, so do not queue far beyond what it can drain.
      const backlog = await db
        .prepare(`SELECT COUNT(*)::INTEGER AS count FROM ai_knowledge_native_outbox WHERE project_id = ? AND status IN ('queued', 'running')`)
        .get(row.project_id);
      if (Number(backlog?.count || 0) >= OUTBOX_BACKLOG_LIMIT) {
        await db
          .prepare(
            `UPDATE ai_knowledge_refresh SET status = 'waiting', next_at = CURRENT_TIMESTAMP + (?::INTEGER * INTERVAL '1 millisecond'), updated_at = CURRENT_TIMESTAMP WHERE project_id = ?`,
          )
          .run(BACKLOG_WAIT_MS, row.project_id);
        return { status: "waiting", project_id: row.project_id };
      }
      const records = await db.prepare(RECORDS_SQL).all(row.project_id, ...parseCursor(row.cursor), BATCH_SIZE);
      const previous = row.cursor ? row.last_result || {} : {};
      const totals = { ...emptyTotals(), ...previous, by_kind: { ...(previous.by_kind || {}) } };
      const states = records.length
        ? new Map((await db.prepare(INDEX_STATE_SQL).all(row.project_id, records.map(({ kind, id }) => ({ kind, id })))).map((item) => [`${item.kind}:${item.id}`, item]))
        : new Map();
      const wanted = [];
      for (const record of records) {
        totals.scanned++;
        const per = kindTotals(totals, record.kind);
        per.scanned++;
        const outcome = await classify(row.project_id, record, states.get(`${record.kind}:${record.id}`));
        if (outcome === "unchanged") totals.unchanged++;
        else if (outcome === "deleted") totals.deleted++;
        else {
          totals[outcome]++;
          wanted.push({ kind: record.kind, id: record.id });
        }
      }
      let queued = 0;
      if (wanted.length) {
        const accepted = await db.prepare(ENQUEUE_SQL).all(row.project_id, wanted);
        queued = accepted.length;
        for (const item of accepted) kindTotals(totals, item.kind).queued++;
        // Records already waiting in the outbox are in flight, not lost.
        totals.pending += wanted.length - queued;
      }
      totals.queued += queued;
      const more = records.length === BATCH_SIZE;
      await db
        .prepare(
          `UPDATE ai_knowledge_refresh SET cursor = ?, requested = ?, status = ?, last_result = ?, last_error = NULL,
      last_started_at = CASE WHEN cursor = '' THEN CURRENT_TIMESTAMP ELSE last_started_at END,
      last_completed_at = CASE WHEN ? THEN last_completed_at ELSE CURRENT_TIMESTAMP END,
      next_at = CURRENT_TIMESTAMP + (?::INTEGER * INTERVAL '1 millisecond'), updated_at = CURRENT_TIMESTAMP WHERE project_id = ?`,
        )
        .run(more ? records.at(-1).cursor : "", more ? row.requested : false, more ? "scanning" : "completed", totals, more, more ? BETWEEN_BATCHES_MS : row.interval_ms, row.project_id);
      return { project_id: row.project_id, ...totals, more };
    })();
  } catch (error) {
    if (projectId)
      await db
        .prepare(
          `UPDATE ai_knowledge_refresh SET status = 'failed',
      last_error = 'Refresh could not complete. It will retry shortly; check processing activity if this persists.',
      next_at = CURRENT_TIMESTAMP + INTERVAL '1 minute' WHERE project_id = ?`,
        )
        .run(projectId);
    throw error;
  }
}

module.exports = {
  get,
  configure,
  request,
  processDue,
  ensureSchedules,
  DEFAULT_INTERVAL_MS,
  _internals: { interval, parseCursor, RECORDS_SQL, INDEX_STATE_SQL, ENQUEUE_SQL, BATCH_SIZE, OUTBOX_BACKLOG_LIMIT, classify, NATIVE_KINDS },
};
