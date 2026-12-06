'use strict';
// Typed, read-only analytics over fixed project projections.
//
// The model chooses WHAT to measure (an entity, up to two dimensions, exact filters, a trailing window) and this
// module decides HOW: the SQL, columns, joins and permissions all come from the knowledge aggregate catalog, values
// are bound parameters, and every read runs on the MCP read-only connection with its statement timeout. A result is
// complete (every group, exact totals) or it is declined with a correction; it is never sampled or estimated.
const z = require('zod');
const db = require('./readDatabase');
const { permit, fail } = require('./auth');
const { withDeadline } = require('./mcpDeadline');
const aggregates = require('@hellotest/knowledge/backend/services/knowledgeAggregates.service');

const DIMENSIONS = aggregates.DIMENSIONS;
const schema = z.object({
  entity: z.enum(Object.keys(aggregates.TOOL_ENTITIES)),
  measure: z.enum(['count', 'average_duration']).default('count'),
  group_by: z.array(z.enum(DIMENSIONS)).max(2).default([]),
  filters: z.record(z.string().max(40), z.array(z.string().min(1).max(80)).min(1).max(6)).default({}),
  days: z.number().int().min(2).max(30).optional(),
  app_type_id: z.string().min(1).max(255).optional(),
  timeout_ms: z.number().int().min(1).max(10000).default(8000)
}).strict();

// The aggregate engine reads through a prepare().all()/get() store. This one is the MCP read-only projection pool.
const readOnlyStore = {
  prepare: sql => ({ all: (...values) => db.all(sql, ...values), get: async (...values) => (await db.all(sql, ...values))[0] })
};

async function query(actor, args, signal) {
  return withDeadline(async boundedSignal => {
    let spec;
    try { spec = aggregates.normalizeSpec({ ...args, filters: args.filters }); }
    catch (error) { throw fail(error.publicMessage || error.message, 400, 'MCP_INVALID_ARGUMENT'); }
    const entity = aggregates.ENTITIES[spec.entity];
    await permit(actor, entity.permission);
    boundedSignal.throwIfAborted();
    if (args.app_type_id) {
      const [application] = await db.all('SELECT project_id FROM app_types WHERE id = ?', args.app_type_id);
      if (application?.project_id !== actor.projectId) throw fail('Application is outside this MCP project.', 403, 'MCP_GRAPH_SCOPE');
    }
    const observedAt = new Date();
    const outcome = await aggregates.analyze({ projectId: actor.projectId, appTypeId: args.app_type_id, spec, store: readOnlyStore, signal: boundedSignal, observedAt });
    boundedSignal.throwIfAborted();
    const base = { source: 'authorized_aggregate_projection', entity: args.entity, observed_at: observedAt.toISOString(),
      scope: args.app_type_id ? 'selected application' : 'selected project', vocabulary: outcome.vocabulary };
    if (!outcome.hit) return { ...base, evidence: [], gap: outcome.gap };
    const { series, group_by, group_dimensions, total, filters, period, unit, difference, value, sample_count } = outcome.result;
    return { ...base, evidence: [outcome.hit], gap: null,
      summary: { group_by: group_by || null, group_dimensions: group_dimensions || null, filters, period: period || null, unit: unit || null,
        total: total ?? value ?? null, sample_count: sample_count ?? null, difference: difference || null, group_count: series?.length ?? 0 } };
  }, { signal, timeoutMs: args.timeout_ms });
}

const description = 'Compute an exact, permission-checked breakdown of project records: counts or average duration of defects, test_cases, test_runs, test_results or stories, optionally grouped by up to two dimensions (defects: status, severity, priority; test_cases: status, priority, automation_status, traceability; test_runs: status, execution_mode; stories: status, priority, sprint, coverage, automation_coverage), filtered by exact values, or trended over the last 2-30 complete UTC days by creation date. Use this for totals, distributions, comparisons and trends instead of paging records. Returns complete groups with totals as cited evidence, or a gap that lists valid values. No SQL, joins or free text.';

module.exports = { schema, query, description, DIMENSIONS };
