"use strict";

const { fingerprint, sanitizeAiText } = require("@hellotest/platform/backend/src/security/aiTextPolicy");

const projections = {
  requirements: { scope: "stories", label: "Stories", permission: "requirement.view" },
  test_cases: { scope: "test-cases", label: "Test Cases", permission: "testcase.view", appScoped: true },
  executions: { scope: "runs", label: "Test Runs", permission: "run.view", appScoped: true },
  defects: { scope: "bugs", label: "Defects", permission: "feedback.view" }
};

// Receipts hold up to this many rows / bytes; the model prompt budget, not the page size, is the limit.
const MAX_RECEIPT_ROWS = 25;
const MAX_RECEIPT_BYTES = 3200;

const clean = (value, limit) => sanitizeAiText(String(value ?? "").slice(0, limit)).text;
const isRecord = value => value && typeof value === "object" && !Array.isArray(value);

function scopeProjection(args, appTypeId) {
  if (!appTypeId) return args;
  const filters = Array.isArray(args.filters) ? args.filters : [];
  const existing = filters.filter(filter => filter.field === "app_type_id");
  if (!Object.hasOwn(projections, args.entity) || !projections[args.entity].appScoped
    || existing.some(filter => filter.op !== "eq" || filter.value !== appTypeId)
    || (!existing.length && filters.length >= 8)) {
    throw Object.assign(new Error("The record projection cannot enforce the selected application."), {
      statusCode: 403, code: "MCP_CONTEXT_SCOPE_MISMATCH"
    });
  }
  return existing.length ? args : { ...args, filters: [...filters, { field: "app_type_id", op: "eq", value: appTypeId }] };
}

function projectReadEvidence({ result, projectId, appTypeId, args }) {
  if (!projectId || !isRecord(result) || result.source !== "authorized_postgresql_projection"
    || result.entity !== args?.entity || !Object.hasOwn(projections, result.entity)
    || !Array.isArray(result.rows) || !result.rows.length) return null;
  const source = projections[result.entity];
  if (appTypeId && !source.appScoped) return null;
  const payload = {
    evidence_type: "authorized_record_projection",
    evidence_permissions: [source.permission],
    scope: appTypeId ? "selected application" : "selected project",
    rows_returned: result.rows.length,
    more_pages: result.next_offset != null,
    row_subset: true,
    observed_at: clean(result.observed_at, 40),
    rows: []
  };
  // Keep this receipt inside the per-evidence model prompt, but large enough to answer a "list the ..." request
  // with a useful table. A page of records is never a population count, even if all rows are visible.
  for (const row of result.rows.slice(0, MAX_RECEIPT_ROWS)) {
    if (!isRecord(row)) continue;
    const cells = Object.fromEntries(Object.entries(row).filter(([key, value]) => /^[a-z][a-z0-9_]{0,45}$/i.test(key)
      && (value === null || ["string", "boolean", "number"].includes(typeof value))).map(([key, value]) => [
      key, typeof value === "string" ? clean(value, 120) : value
    ]));
    if (!Object.keys(cells).length) continue;
    payload.rows.push(cells);
    if (Buffer.byteLength(JSON.stringify(payload)) > MAX_RECEIPT_BYTES) {
      payload.rows.pop();
      break;
    }
  }
  if (!payload.rows.length) return null;
  const content = JSON.stringify(payload);
  const sourceId = `live-project-${projectId}-${source.scope}`;
  const digest = fingerprint(`${sourceId}:${appTypeId || ""}:${content}`);
  const chunkId = `live-read-${digest.slice(0, 36)}`;
  const title = `${source.label} · authorized record page`;
  return {
    id: chunkId, source_id: sourceId, source_kind: "live_project", source_ref_id: projectId, chunk_id: chunkId,
    document_id: `live-project-${projectId}`, title, content, score: 1,
    citation: { id: `K-${chunkId}`, source_id: sourceId, source_kind: "live_project", source_ref_id: projectId,
      chunk_id: chunkId, label: title, chunk_hash: digest, excerpt: content, location: { heading: title } }
  };
}

module.exports = { scopeProjection, projectReadEvidence };
