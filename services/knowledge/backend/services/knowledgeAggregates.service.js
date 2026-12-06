"use strict";

const db = require("@hellotest/platform/backend/src/db");
const permissionService = require("@hellotest/platform/backend/services/permission.service");
const featureFlagService = require("@hellotest/platform/backend/services/featureFlag.service");
const { applicationPredicate } = require("@hellotest/platform/backend/src/utils/agentEvidenceScopeSql");
const { fingerprint, sanitizeAiText } = require("@hellotest/platform/backend/src/security/aiTextPolicy");

// All table names, measures, dimensions and conditions come from this catalog.
// A question can select a known operation and bound values, never a SQL fragment.
const ENTITIES = Object.freeze({
  bug: { label: "defects", scope: "aggregate-bugs", liveScope: "bugs", permission: "feedback.view", noun: /\b(?:defects?|bugs?|issues?)\b/gi,
    from: "feedback", where: "feedback.project_id = ?", appKind: "bug", alias: "feedback", status: "feedback.status", severity: "feedback.severity", priority: "feedback.priority", created: "feedback.created_at" },
  execution_result: { label: "test result attempts", scope: "aggregate-run-results", liveScope: "runs", permission: "result.view",
    noun: /\b(?:test (?:case )?(?:results?|attempts?|executions?)|result attempts?|(?:run |case )?results?)\b/gi,
    from: "execution_results JOIN executions ON executions.id = execution_results.execution_id", where: "executions.project_id = ?",
    appKind: "test_case", alias: "execution_results", status: "execution_results.status", created: "execution_results.created_at",
    duration: "CASE WHEN execution_results.duration_ms >= 0 THEN execution_results.duration_ms END",
    durationPopulation: "execution_results.status IN ('passed', 'failed', 'blocked', 'aborted', 'skipped')",
    durationDescription: "Measured active duration of finalized test result attempts, including separately recorded retries." },
  execution: { label: "test runs", scope: "aggregate-runs", liveScope: "runs", permission: "run.view", noun: /\b(?:(?:test )?runs?|executions?)\b/gi,
    from: "executions", where: "executions.project_id = ?", appKind: "run", alias: "executions", status: "executions.status", created: "executions.created_at",
    execution_mode: "executions.execution_mode",
    duration: `CASE WHEN executions.started_at IS NOT NULL AND executions.ended_at >= executions.started_at
      THEN EXTRACT(EPOCH FROM (executions.ended_at - executions.started_at)) * 1000
      WHEN executions.duration_ms >= 0 THEN executions.duration_ms END`,
    durationPopulation: "executions.status IN ('passed', 'failed', 'skipped', 'blocked', 'cancelled', 'aborted', 'partially_completed', 'completed')",
    durationDescription: "Measured elapsed duration of finalized Test Runs, using recorded duration when valid timestamps are unavailable." },
  requirement: { label: "stories", scope: "aggregate-stories", liveScope: "stories", permission: "requirement.view", noun: /\b(?:stor(?:y|ies)|requirements?)\b/gi,
    from: "requirements", where: "requirements.project_id = ?", appKind: "story", alias: "requirements", status: "requirements.status", priority: "requirements.priority", created: "requirements.created_at",
    // Delivery and traceability views of Stories: which Sprint, whether any Test Case is linked, and whether one is automation ready.
    sprint: "(SELECT iteration.name FROM requirement_iterations iteration WHERE iteration.id = requirements.iteration_id)",
    coverage: "CASE WHEN EXISTS (SELECT 1 FROM requirement_test_cases link WHERE link.requirement_id = requirements.id) THEN 'covered' ELSE 'not covered' END",
    automation_coverage: `CASE WHEN NOT EXISTS (SELECT 1 FROM requirement_test_cases link WHERE link.requirement_id = requirements.id) THEN 'no test cases'
      WHEN EXISTS (SELECT 1 FROM requirement_test_cases link JOIN test_cases linked_case ON linked_case.id = link.test_case_id
        WHERE link.requirement_id = requirements.id AND linked_case.automation_status = 'ready') THEN 'automated' ELSE 'manual only' END` },
  test_case: { label: "test cases", scope: "aggregate-test-cases", liveScope: "test-cases", permission: "testcase.view", noun: /\b(?:test cases?|cases)\b/gi,
    from: "test_cases JOIN app_types ON app_types.id = test_cases.app_type_id", where: "app_types.project_id = ?", appKind: "test_case", alias: "test_cases", status: "test_cases.status", priority: "test_cases.priority",
    automation_status: "test_cases.automation_status", created: "test_cases.created_at",
    traceability: "CASE WHEN EXISTS (SELECT 1 FROM requirement_test_cases link WHERE link.test_case_id = test_cases.id) THEN 'linked to a story' ELSE 'not linked to a story' END" }
});
const ENTITY_ORDER = ["execution_result", "bug", "execution", "test_case", "requirement"];
const COUNT_INTENT = /\b(?:how many|(?:total\s+)?(?:number|count) of|counts?|total)\b/gi;
const AVERAGE_INTENT = /\b(?:average|mean|avg)\b/gi;
const DURATION = /\b(?:duration|elapsed time|execution time|time)\b/gi;
const COMPARISON = /\b(?:compare|comparison of|versus|vs\.?|difference between)\b/gi;
const DIMENSIONS = ["status", "severity", "priority", "automation_status", "execution_mode", "sprint", "coverage", "automation_coverage", "traceability"];
// Wording the model-facing analytics tool accepts for each entity. Internal keys stay private to this module.
const TOOL_ENTITIES = Object.freeze({ defects: "bug", test_cases: "test_case", test_runs: "execution", test_results: "execution_result", stories: "requirement" });
const MAX_MATRIX_SERIES = 72;
const MAX_WHERE_VALUES = 6;
const DIMENSION_WORD = "(?:status|severity|priority|execution[\\s_]+mode|automation[\\s_]+status|sprint)";
const GROUP = new RegExp(`\\b(?:(?:grouped\\s+|broken down\\s+)?by\\s+(${DIMENSION_WORD}(?:\\s*(?:\\/|,|&|\\band\\b)\\s*(?:by\\s+)?${DIMENSION_WORD})?)|(${DIMENSION_WORD}(?:\\s*-\\s*wise|\\s+(?:breakdown|distribution))))\\b`, "gi");
const DAILY = /\b(?:by day|per day|daily)\b/gi;
const DAYS_WINDOW = /\b(?:(?:for|over|in)\s+)?(?:the\s+)?(?:last|past)\s+(\d{1,2})\s+(?:complete\s+)?(?:UTC\s+)?(?:calendar\s+)?days\b/gi;
const QUALIFIER_WORDS = /\b(failed|failing|passed|passing|blocked|open|opened|closed|resolved|reopened|draft|ready|done|completed|complete|running|queued|pending|paused|aborted|skipped|cancelled|canceled|critical|blocker|major|minor|trivial|high|medium|low)\b/gi;
// How people say a Test Case's automation state. Each phrase becomes an exact automation_status filter, never a loose word match.
const AUTOMATION_STATES = [
  [/\b(?:not\s+(?:yet\s+)?automated|un-?automated|without\s+automation|manual\s+only)\b/gi, "not_automated"],
  [/\b(?:partially\s+automated|incompletely\s+automated|(?:with\s+)?incomplete\s+automation)\b/gi, "incomplete"],
  [/\b(?:automation[\s-]+ready|ready\s+for\s+automation|fully\s+automated|automated)\b/gi, "ready"]
];
const FOLLOW_UP = /^(?:and|also|what about|how about)\s+(?:the\s+)?([a-z]+)(?:\s+ones)?[?!\.\s]*$/i;
const SYNONYMS = { failing: "failed", passing: "passed", opened: "open", complete: "completed", canceled: "cancelled" };
const MAX_BUCKETS = 12;
const MAX_COMBINED_BUCKETS = 30;
const MAX_COMPARISON_BUCKETS = 6;
const MAX_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;
const PART_SEPARATOR = " · ";
const filler = /\b(?:what|is|are|there|do|we|have|can|could|you|please|show|tell|give|me|the|a|an|of|that|were|for|with|and|in|as|break\s+down|breakdown|distribution|group|summari[sz]e|bar|pie|line|chart|table|graph|plot|our|currently)\b/gi;

const canonical = word => SYNONYMS[String(word).toLowerCase()] || String(word).toLowerCase();
const matches = (value, pattern) => Array.from(value.matchAll(pattern));
const groupDimensions = spec => Array.isArray(spec.groupBy) ? spec.groupBy : spec.groupBy === undefined ? [] : [spec.groupBy];
const supportsGrouping = (entity, dimensions) => dimensions.length <= 2 && new Set(dimensions).size === dimensions.length
  && dimensions.every(dimension => DIMENSIONS.includes(dimension) && entity[dimension]);

// Every meaningful token must map to a supported operator, entity or filter.
// For example, unknown labels, date windows and joins never become plain totals.
function detect(question) {
  let text = String(question || "").trim().replace(/\bwhat['’]s\b/gi, "what is");
  // "execution mode" names a grouping, not a Test Run noun: keep it whole until the grouping is read.
  text = text.replace(/\bexecution\s+mode\b/gi, "execution_mode");
  const average = matches(text, AVERAGE_INTENT).length > 0;
  const count = matches(text, COUNT_INTENT).length > 0;
  const comparison = matches(text, COMPARISON).length > 0;
  const dimensions = [...new Set(matches(text, GROUP).flatMap(match => (match[1] || match[2]).toLowerCase().match(/\b(?:status|severity|priority|execution[\s_]+mode|automation[\s_]+status|sprint)\b/g) || []).map(word => word.replace(/\s+/g, "_")))];
  const daily = matches(text, DAILY).length > 0;
  const windows = matches(text, DAYS_WINDOW);
  const days = daily && windows.length === 1 ? Number(windows[0][1]) : null;
  if ((!average && !count && !comparison && !dimensions.length && !daily) || (average && (count || !matches(text, DURATION).length))
    || dimensions.length > 2 || (comparison && dimensions.length)
    || (daily && (!days || days < 2 || days > MAX_DAYS || average || comparison || dimensions.length))) return null;
  const groupBy = dimensions.length > 1 ? dimensions : dimensions[0];
  if (average) text = text.replace(DURATION, " ");

  // Remove nouns as phrases, with Test Result phrases ahead of shorter terms.
  const entities = [];
  for (const entity of ENTITY_ORDER) {
    if (!matches(text, ENTITIES[entity].noun).length) continue;
    entities.push(entity);
    text = text.replace(ENTITIES[entity].noun, " ");
  }
  if (entities.length !== 1 || (average && !ENTITIES[entities[0]].duration) || !supportsGrouping(ENTITIES[entities[0]], dimensions)) return null;
  let where;
  if (entities[0] === "test_case") {
    for (const [pattern, value] of AUTOMATION_STATES) {
      if (!matches(text, pattern).length) continue;
      where = { automation_status: [value] };
      text = text.replace(pattern, " ");
      break;
    }
  }
  const qualifiers = [...new Set(matches(text, QUALIFIER_WORDS).map(match => canonical(match[1])))];
  if (comparison && (qualifiers.length < 2 || qualifiers.length > MAX_COMPARISON_BUCKETS)) return null;
  if (daily && qualifiers.length && !/\bcreated\b/i.test(text)) return null;
  const calendar = daily ? text.replace(DAILY, " ").replace(DAYS_WINDOW, " ").replace(/\b(?:created|trend)\b/gi, " ") : text;
  const remainder = calendar.replace(COUNT_INTENT, " ").replace(AVERAGE_INTENT, " ").replace(COMPARISON, " ").replace(GROUP, " ")
    .replace(/\b(?:as|in)\s+(?:a\s+)?(?:(?:plain\s+)?(?:text|prose)|bullet(?:ed)?\s+(?:list|points)|bullets|numbered\s+(?:list|steps)|list|stack(?:ed)?(?:\s+bar)?\s+(?:chart|graph)|donut(?:\s+chart)?|doughnut(?:\s+chart)?)\b/gi, " ")
    .replace(/\bwithout\s+(?:(?:a|any)\s+)?(?:chart|table|visual)\b/gi, " ")
    .replace(QUALIFIER_WORDS, " ").replace(/\b(?:in|within)\s+(?:the\s+|this\s+|our\s+|the current\s+)?(?:project|application)\b/gi, " ");
  const unbound = (average ? remainder.replace(/\b(?:milliseconds|ms)\b/gi, " ") : remainder)
    .replace(filler, " ").replace(/[\s,.?:!()]+/g, "");
  if (unbound) return null;
  return { entity: entities[0], qualifiers, ...(where ? { where } : {}), ...(average ? { metric: "average" } : {}),
    ...(groupBy ? { groupBy } : {}), ...(comparison ? { comparison: true } : {}), ...(days ? { days } : {}) };
}

function detectWithHistory(question, history = []) {
  const current = detect(question);
  if (current) return current;
  const match = String(question || "").trim().match(FOLLOW_UP);
  if (!match || !matches(match[1], QUALIFIER_WORDS).length) return null;
  const previous = [...(Array.isArray(history) ? history : [])].reverse().find(message => message?.role === "user" && typeof message.content === "string");
  const earlier = detect(previous?.content);
  // A short follow-up may replace one existing qualifier. A multi-filter
  // question or comparison needs an explicit new scope to carry its meaning.
  return earlier && !earlier.groupBy && !earlier.comparison && !earlier.days && earlier.qualifiers.length <= 1
    ? { ...earlier, qualifiers: [canonical(match[1])], ...(earlier.qualifiers.length ? { previousQualifier: earlier.qualifiers[0] } : {}) } : null;
}

const allowedToView = async (user, permission, projectId) => {
  if (!user) return false;
  try {
    return await permissionService.hasPermission(user, permission, projectId)
      && await featureFlagService.areEnabled(featureFlagService.getFeatureKeysForPermission(permission), { user });
  } catch { return false; }
};

const quote = value => `'${String(value).replace(/'/g, "''")}'`;
const provenance = (sql, labels) => {
  let index = 0;
  return sql.replace(/\?/g, () => labels[index++] ?? ":filter").replace(/\s+/g, " ");
};
const normalizedColumn = column => `LOWER(${column})`;
const number = value => value == null ? null : Number.isFinite(Number(value)) ? Number(value) : null;

function completedUtcDays(observedAt, days) {
  const end = new Date(observedAt);
  end.setUTCHours(0, 0, 0, 0);
  const start = new Date(end.getTime() - days * DAY_MS);
  return { start, end, labels: Array.from({ length: days }, (_, index) => new Date(start.getTime() + index * DAY_MS).toISOString().slice(0, 10)) };
}

async function compute({ projectId, appTypeId, spec, store = db, signal, observedAt = new Date() }) {
  const entity = Object.hasOwn(ENTITIES, spec?.entity) ? ENTITIES[spec.entity] : null;
  if (!entity || !Array.isArray(spec.qualifiers) || spec.qualifiers.length > MAX_COMPARISON_BUCKETS
    || (spec.metric !== undefined && spec.metric !== "average")) return null;
  const dimensions = groupDimensions(spec);
  const average = spec.metric === "average";
  if ((average && !entity.duration) || !supportsGrouping(entity, dimensions) || (spec.comparison && dimensions.length)) return null;
  // A calendar window may carry one more dimension (a stacked daily trend); regex-detected questions never do.
  if (spec.days !== undefined && (!Number.isInteger(spec.days) || spec.days < 2 || spec.days > MAX_DAYS || average || spec.comparison || dimensions.length > 1)) return null;
  const window = spec.days ? completedUtcDays(observedAt, spec.days) : null;
  const application = applicationPredicate(entity.appKind, entity.alias, appTypeId);
  const conditions = [`${entity.where}${application.sql}`];
  const params = [projectId, ...application.params];
  const labels = [":project_id", ...application.params.map(() => ":app_type_id")];
  const filters = {};
  let comparisonDimension;
  signal?.throwIfAborted();

  // Exact, model-supplied dimension filters. Values are bound parameters; the column always comes from the catalog.
  const where = spec.where === undefined ? {} : spec.where;
  if (!where || typeof where !== "object" || Array.isArray(where) || (spec.comparison && Object.keys(where).length)) return null;
  for (const [dimension, values] of Object.entries(where)) {
    if (!DIMENSIONS.includes(dimension) || !entity[dimension] || !Array.isArray(values) || !values.length || values.length > MAX_WHERE_VALUES
      || values.some(value => typeof value !== "string" || !value.trim() || value.length > 80)) return null;
    const lowered = [...new Set(values.map(value => value.trim().toLowerCase()))];
    conditions.push(`${normalizedColumn(entity[dimension])} IN (${lowered.map(() => "?").join(", ")})`);
    params.push(...lowered);
    labels.push(...lowered.map(quote));
    filters[dimension] = lowered.length === 1 ? lowered[0] : lowered;
  }

  if (spec.qualifiers.length) {
    const distinct = async column => (await store.prepare(`SELECT DISTINCT ${normalizedColumn(column)} AS value FROM ${entity.from} WHERE ${conditions[0]} LIMIT 101`).all(...params))
      .map(row => row.value).filter(Boolean);
    // The unqualified vocabulary retains its existing meaning. Priority is
    // available as an explicit grouping dimension.
    const available = ["status", "severity"].filter(dimension => entity[dimension]);
    const values = await Promise.all(available.map(dimension => distinct(entity[dimension])));
    signal?.throwIfAborted();
    if (values.some(list => list.length > 100)) return null;
    const dimensionOf = word => {
      const matching = available.filter((_, index) => values[index].includes(word));
      return matching.length === 1 ? matching[0] : null;
    };
    if (spec.previousQualifier && dimensionOf(spec.previousQualifier) !== dimensionOf(spec.qualifiers[0])) return null;
    if (spec.comparison) {
      comparisonDimension = dimensionOf(spec.qualifiers[0]);
      if (!comparisonDimension || spec.qualifiers.some(word => dimensionOf(word) !== comparisonDimension)) return null;
      conditions.push(`${normalizedColumn(entity[comparisonDimension])} IN (${spec.qualifiers.map(() => "?").join(", ")})`);
      params.push(...spec.qualifiers);
      labels.push(...spec.qualifiers.map(quote));
      filters[comparisonDimension] = spec.qualifiers;
    } else for (const word of spec.qualifiers) {
      const dimension = dimensionOf(word);
      if (!dimension || Object.hasOwn(filters, dimension)) return null;
      filters[dimension] = word;
      conditions.push(`${normalizedColumn(entity[dimension])} = ?`);
      params.push(word);
      labels.push(quote(word));
    }
  }

  if (window) {
    conditions.push(`${entity.created} >= ?::timestamptz AND ${entity.created} < ?::timestamptz`);
    params.push(window.start.toISOString(), window.end.toISOString());
    labels.push(":start_utc", ":end_utc");
  }

  if (average) conditions.push(entity.durationPopulation);
  const selections = average ? `ROUND(AVG((${entity.duration})::NUMERIC), 2) AS value, COUNT(${entity.duration})::BIGINT AS sample_count` : "COUNT(*)::INTEGER AS count";
  const from = `FROM ${entity.from} WHERE ${conditions.join(" AND ")}`;
  const groups = window ? ["day", ...dimensions] : comparisonDimension ? [comparisonDimension] : dimensions;
  if (!groups.length) {
    const sql = `SELECT ${selections} ${from}`;
    const row = await store.prepare(sql).get(...params);
    signal?.throwIfAborted();
    const value = number(average ? row?.value : row?.count);
    const sampleCount = average ? number(row?.sample_count) : null;
    if (average ? !Number.isSafeInteger(sampleCount) || (sampleCount === 0 ? value !== null : value === null) : !Number.isSafeInteger(value)) return null;
    return { value, filters, query: provenance(sql, labels), ...(average ? { unit: "milliseconds", sample_count: sampleCount } : {}) };
  }

  const dayColumn = `TO_CHAR(${entity.created} AT TIME ZONE 'UTC', 'YYYY-MM-DD')`;
  const columns = window ? [dayColumn, ...dimensions.map(group => normalizedColumn(entity[group]))] : groups.map(group => normalizedColumn(entity[group]));
  const aliases = groups.map((_, index) => index === 0 ? "label" : `label_${index + 1}`);
  const rowLimit = window ? (dimensions.length ? MAX_MATRIX_SERIES : window.labels.length) : (groups.length > 1 ? MAX_COMBINED_BUCKETS : MAX_BUCKETS);
  const keys = columns.map((column, index) => `${column} AS ${aliases[index]}`).join(", ");
  const orderBy = columns.map(column => `${column} NULLS LAST`).join(", ");
  const sql = `SELECT ${keys}, ${selections} ${from} GROUP BY ${columns.join(", ")} ORDER BY ${orderBy} LIMIT ${rowLimit + 1}`;
  const rows = await store.prepare(sql).all(...params);
  signal?.throwIfAborted();
  if (rows.length > rowLimit) return null;
  const partLabel = (row, index) => row[aliases[index]]?.trim() || `No ${groups[index].replace(/_/g, " ")} set`;
  let series;
  if (window && dimensions.length) {
    // Every day gets every observed group (zero when absent) so a stacked trend has no holes.
    const columnLabels = [...new Set(rows.map(row => partLabel(row, 1)))];
    if (window.labels.length * columnLabels.length > MAX_MATRIX_SERIES) return null;
    const counts = new Map(rows.map(row => [`${row.label}\u0000${partLabel(row, 1)}`, number(row.count)]));
    series = window.labels.flatMap(day => columnLabels.map(column => ({ label: `${day}${PART_SEPARATOR}${column}`, value: counts.get(`${day}\u0000${column}`) ?? 0 })));
  } else {
    const selectedLabels = window?.labels || (spec.comparison ? spec.qualifiers : null);
    const data = selectedLabels ? selectedLabels.map(label => rows.find(row => row.label === label) || { label, count: 0 }) : rows;
    series = data.map(row => ({ label: groups.map((_, index) => partLabel(row, index)).join(PART_SEPARATOR),
      value: average ? number(row.value) : number(row.count), ...(average ? { sample_count: number(row.sample_count) ?? 0 } : {}) }));
  }
  // A part that contains the separator would make a combined label ambiguous.
  if (groups.length > 1 && series.some(point => point.label.split(PART_SEPARATOR).length !== groups.length)) return null;
  if (series.some(point => point.label.length > 120)
    || new Set(series.map(point => point.label.toLowerCase())).size !== series.length || (!average && series.some(point => !Number.isSafeInteger(point.value)))) return null;
  const difference = spec.comparison && series.length === 2 && series.every(point => Number.isFinite(point.value))
    ? { value: Number(Math.abs(series[0].value - series[1].value).toFixed(2)),
      higher_label: series[0].value === series[1].value ? null : (series[0].value > series[1].value ? series[0].label : series[1].label) } : null;
  return { filters, query: provenance(sql, labels), series, group_by: groups.join(" and "), ...(groups.length > 1 ? { group_dimensions: groups } : {}), complete: true, partition: !average && !spec.comparison,
    ...(window ? { period: { start_date: window.labels[0], end_date_exclusive: window.end.toISOString().slice(0, 10), time_zone: "UTC", complete_calendar_days: spec.days } } : {}),
    ...(difference ? { difference } : {}),
    ...(average ? { unit: "milliseconds" } : { total: series.reduce((total, point) => total + point.value, 0) }) };
}

function factHit({ projectId, appTypeId, spec, result, asOf }) {
  const entity = ENTITIES[spec.entity];
  const metric = spec.metric || "count";
  const label = metric === "average" ? `average duration of ${entity.label}` : `count of ${entity.label}`;
  const filterText = Object.entries(result.filters).map(([name, value]) => `${name} ${Array.isArray(value) ? value.join(" versus ") : value}`).join(", ");
  const title = `Computed ${label}${result.group_by && !spec.comparison ? ` by ${result.group_by}` : ""}${result.period ? ` over ${result.period.complete_calendar_days} complete UTC days` : ""}${filterText ? ` (${filterText})` : ""}`;
  const content = sanitizeAiText(JSON.stringify({ computed_fact: true, metric, entity: entity.label, ...result, as_of: asOf,
    scope: appTypeId ? "All matching records in the selected application." : "All matching records in the selected project.",
    ...(metric === "average" ? { measurement: entity.durationDescription } : {}),
    ...(result.period ? { measurement: "Records grouped by their creation date in UTC." } : {}),
    ...(spec.comparison ? { comparison: true } : {}) })).text;
  const hash = fingerprint(`${projectId}:${appTypeId || ""}:${content}`);
  const chunkId = `live-${entity.scope}-${hash.slice(0, 32)}`;
  const sourceId = `live-project-${projectId}-${entity.scope}`;
  const documentId = `live-project-${projectId}`;
  return {
    id: chunkId, chunk_id: chunkId, document_id: documentId, source_id: sourceId, title, source_kind: "live_project", source_ref_id: projectId,
    content, excerpt: content.slice(0, 700), risk_flags: [], score: 1, relevance: 1, lexical_score: 1, semantic_score: 0, computed_fact: true,
    citation: { id: `K-${chunkId}`, label: title, source_id: sourceId, source_kind: "live_project", source_ref_id: projectId, source_uri: null,
      document_id: documentId, chunk_id: chunkId, excerpt: content.slice(0, 700), source_hash: fingerprint(`project:${projectId}`),
      version_hash: hash, chunk_hash: hash, location: { heading: title, chunk_index: 0, char_start: 0, char_end: content.length, page: null } }
  };
}

function matchRequest({ question, history, filters = {} } = {}) {
  const spec = detectWithHistory(question, history);
  if (!spec || filters.as_of || filters.collection_ids?.length || filters.source_ids?.length || Object.keys(filters.evidence_scope || {}).length) return null;
  const entity = ENTITIES[spec.entity];
  if (Array.isArray(filters.requested_scopes) && !filters.requested_scopes.includes(entity.liveScope)) return null;
  if (filters.source_kinds?.length && !filters.source_kinds.includes(spec.entity)) return null;
  if (/\b(?:in|within)\s+(?:the\s+|this\s+|our\s+|the current\s+)?application\b/i.test(question) && !filters.app_type_id) return null;
  return spec;
}

async function hits({ projectId, user, question, history, filters = {}, store = db, signal, now = () => new Date() }) {
  const spec = matchRequest({ question, history, filters });
  if (!spec) return [];
  const entity = ENTITIES[spec.entity];
  if (!await allowedToView(user, entity.permission, projectId)) return [];
  const observedAt = now();
  const appTypeId = filters.app_type_id;
  const result = await compute({ projectId, appTypeId, spec, store, signal, observedAt });
  return result ? [factHit({ projectId, appTypeId, spec, result, asOf: observedAt.toISOString() })] : [];
}

// ---- Model-directed analytics -------------------------------------------------
// A planner chooses a typed specification; the SQL, columns and permissions stay in this catalog.
// Nothing here parses free text, so an unusual phrasing cannot silently become a different calculation.
const specError = (message, code = "ANALYTICS_SPEC_INVALID") => Object.assign(new Error(message), { statusCode: 400, code, publicMessage: message });
const dimensionLabel = dimension => dimension.replace(/_/g, " ");

function catalog() {
  return Object.entries(TOOL_ENTITIES).map(([name, key]) => {
    const entity = ENTITIES[key];
    return { entity: name, label: entity.label, dimensions: DIMENSIONS.filter(dimension => entity[dimension]),
      measures: entity.duration ? ["count", "average_duration"] : ["count"], can_trend_by_creation_day: Boolean(entity.created) };
  });
}

function normalizeSpec(input) {
  const raw = input && typeof input === "object" && !Array.isArray(input) ? input : null;
  if (!raw) throw specError("Provide an analytics specification object.");
  const key = TOOL_ENTITIES[raw.entity] || (Object.hasOwn(ENTITIES, raw.entity) ? raw.entity : null);
  if (!key) throw specError(`Unknown entity. Use one of: ${Object.keys(TOOL_ENTITIES).join(", ")}.`);
  const entity = ENTITIES[key];
  const groupBy = [...new Set((raw.group_by === undefined ? [] : Array.isArray(raw.group_by) ? raw.group_by : [raw.group_by]).map(value => String(value).trim().toLowerCase()))];
  const days = raw.days === undefined || raw.days === null ? undefined : raw.days;
  const metric = raw.measure === undefined || raw.measure === "count" ? undefined : raw.measure === "average_duration" ? "average" : null;
  if (metric === null) throw specError("measure must be count or average_duration.");
  const unsupported = groupBy.filter(dimension => !DIMENSIONS.includes(dimension) || !entity[dimension]);
  if (unsupported.length) throw specError(`${entity.label} cannot be grouped by ${unsupported.join(", ")}. Available: ${DIMENSIONS.filter(dimension => entity[dimension]).join(", ")}.`);
  if (groupBy.length > 2) throw specError("Group by at most two dimensions.");
  if (days !== undefined && (!Number.isInteger(days) || days < 2 || days > MAX_DAYS)) throw specError(`days must be a whole number from 2 to ${MAX_DAYS}.`);
  if (days !== undefined && groupBy.length > 1) throw specError("A daily trend can be split by at most one dimension.");
  if (metric === "average" && !entity.duration) throw specError(`${entity.label} have no measured duration.`);
  if (metric === "average" && days !== undefined) throw specError("Average duration cannot be combined with a daily trend.");
  const where = {};
  for (const [dimension, value] of Object.entries(raw.filters && typeof raw.filters === "object" && !Array.isArray(raw.filters) ? raw.filters : {})) {
    if (!DIMENSIONS.includes(dimension) || !entity[dimension]) throw specError(`${entity.label} cannot be filtered by ${dimension}.`);
    const values = (Array.isArray(value) ? value : [value]).map(item => String(item ?? "").trim().toLowerCase()).filter(Boolean);
    if (!values.length || values.length > MAX_WHERE_VALUES) throw specError(`Filter ${dimension} needs 1 to ${MAX_WHERE_VALUES} values.`);
    where[dimension] = [...new Set(values)];
  }
  return { entity: key, qualifiers: [], ...(Object.keys(where).length ? { where } : {}), ...(metric ? { metric } : {}),
    ...(groupBy.length ? { groupBy: groupBy.length > 1 ? groupBy : groupBy[0] } : {}), ...(days !== undefined ? { days } : {}) };
}

// Valid values for the dimensions a request filters or groups on, so a near-miss ("fail" for "failed")
// becomes an actionable correction instead of a silent zero.
async function dimensionVocabulary({ projectId, appTypeId, spec, store = db, signal }) {
  const entity = ENTITIES[spec.entity];
  const application = applicationPredicate(entity.appKind, entity.alias, appTypeId);
  const names = [...new Set([...Object.keys(spec.where || {}), ...groupDimensions(spec)])];
  const vocabulary = {};
  for (const dimension of names) {
    signal?.throwIfAborted();
    const rows = await store.prepare(`SELECT DISTINCT ${normalizedColumn(entity[dimension])} AS value FROM ${entity.from} WHERE ${entity.where}${application.sql} LIMIT 51`).all(projectId, ...application.params);
    vocabulary[dimension] = rows.map(row => row.value).filter(Boolean).slice(0, 50);
  }
  return vocabulary;
}

/**
 * Compute one authorized aggregate and package it as cited evidence.
 * Returns { gap } when the request cannot be answered exactly (never an approximation).
 */
async function analyze({ projectId, appTypeId, spec, store = db, signal, observedAt = new Date() }) {
  const vocabulary = await dimensionVocabulary({ projectId, appTypeId, spec, store, signal });
  const unknown = Object.entries(spec.where || {}).flatMap(([dimension, values]) =>
    values.filter(value => !vocabulary[dimension]?.includes(value)).map(value => ({ dimension, value })));
  if (unknown.length) return { gap: `No ${dimensionLabel(unknown[0].dimension)} value matches "${unknown[0].value}".`, vocabulary };
  const result = await compute({ projectId, appTypeId, spec, store, signal, observedAt });
  if (!result) return { gap: "This breakdown has too many groups or is not supported. Narrow it with a filter, fewer dimensions or a shorter window.", vocabulary };
  return { result, vocabulary, hit: factHit({ projectId, appTypeId, spec, result, asOf: observedAt.toISOString() }) };
}

module.exports = { catalog, normalizeSpec, analyze, TOOL_ENTITIES, DIMENSIONS, MAX_MATRIX_SERIES, ENTITIES, SCOPE_PERMISSIONS: Object.freeze(Object.fromEntries(Object.values(ENTITIES).map(entity => [entity.scope, [entity.permission]]))),
  compute, detect, detectWithHistory, matchRequest, hits };
