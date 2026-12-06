"use strict";

const CHART_TYPES = new Set(["BAR_CHART", "LINE_CHART", "PIE_CHART", "STACKED_BAR_CHART"]);
const MAX_SERIES = 72;
const PART_SEPARATOR = " · ";
const MAX_STACK_CATEGORIES = 30;
const labelKey = value => typeof value === "string" ? value.trim().toLowerCase() : "";
const chartNumber = value => Number.isFinite(value) && Math.abs(value) <= Number.MAX_SAFE_INTEGER;
const chartLabel = value => typeof value === "string" && value.trim().length > 0 && value.length <= 120 && !/[<>\u0000-\u001f]/.test(value);
const containsOnly = (value, keys) => value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).every(key => keys.includes(key));

function isComputedSource(source, projectId = source?.source_ref_id) {
  const kind = source?.source_kind || source?.citation?.source_kind;
  const id = source?.source_id || source?.citation?.source_id;
  const ref = source?.source_ref_id || source?.citation?.source_ref_id;
  return Boolean(projectId && kind === "live_project" && ref === projectId
    && typeof id === "string" && id.startsWith(`live-project-${projectId}-aggregate-`));
}

// Only complete native snapshots establish the actual label/value pairings.
function readComputedFact(source, projectId = source?.source_ref_id) {
  if (!isComputedSource(source, projectId) || source.visibility?.state === "PARTIAL" || source.representation_type === "MCP_DELIVERY_EXCERPT") return null;
  try {
    const fact = JSON.parse(source.content);
    if (fact?.computed_fact !== true || !["count", "average"].includes(fact.metric) || fact.context_window?.bounded) return null;
    if (fact.series === undefined) {
      return (chartNumber(fact.value) || fact.metric === "average" && fact.value === null) ? fact : null;
    }
    if (fact.complete !== true || !Array.isArray(fact.series) || fact.series.length > MAX_SERIES
      || fact.series.some(item => !chartLabel(item?.label) || !(chartNumber(item.value) || item.value === null))
      || new Set(fact.series.map(item => labelKey(item.label))).size !== fact.series.length) return null;
    if (fact.metric === "count" && (!Number.isSafeInteger(fact.total)
      || fact.series.some(item => !Number.isSafeInteger(item.value) || item.value < 0)
      || fact.series.reduce((total, item) => total + item.value, 0) !== fact.total)) return null;
    // A two-dimension result carries its parts so a stacked chart can be checked cell by cell.
    if (fact.group_dimensions !== undefined) {
      if (!Array.isArray(fact.group_dimensions) || fact.group_dimensions.length !== 2 || fact.group_dimensions.some(item => typeof item !== "string")) return null;
      const parts = fact.series.map(item => item.label.split(PART_SEPARATOR));
      if (parts.some(list => list.length !== 2 || list.some(part => !part))) return null;
      return { ...fact, series: fact.series.map((item, index) => ({ ...item, parts: parts[index] })) };
    }
    return fact;
  } catch { return null; }
}

function computedSources(packet, claimIds) {
  return (packet.evidence || []).flatMap(source => {
    if (!claimIds.has(source.evidence_id)) return [];
    const fact = readComputedFact(source, packet.project_id);
    return fact ? [{ source, fact }] : [];
  });
}

const isoDate = value => /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
const chronological = items => items.every((item, index) => isoDate(item.label) && (!index || item.label > items[index - 1].label));

const isTwoDimensional = fact => Array.isArray(fact?.group_dimensions) && fact.group_dimensions.length === 2 && Array.isArray(fact.series);

// Categories, segments and every value must equal the native two-dimension calculation exactly.
function stackedFromFact(fact, evidenceId) {
  const categories = new Map();
  for (const item of fact.series) {
    const [category, segment] = item.parts;
    if (!categories.has(category)) categories.set(category, []);
    categories.get(category).push({ label: segment, value: item.value });
  }
  return { items: [...categories].map(([label, segments]) => ({ label, segments, evidence_ids: [evidenceId] })) };
}

function validateStackedChart(payload, packet, claimIds) {
  if (!containsOnly(payload, ["title", "unit", "items"]) || !Array.isArray(payload.items) || payload.items.length < 1 || payload.items.length > MAX_STACK_CATEGORIES) return null;
  for (const { source, fact } of computedSources(packet, claimIds)) {
    if (!isTwoDimensional(fact) || fact.metric !== "count" || fact.partition !== true) continue;
    const expected = stackedFromFact(fact, source.evidence_id).items;
    if (payload.items.length !== expected.length) continue;
    const matches = payload.items.every(item => {
      const match = expected.find(candidate => labelKey(candidate.label) === labelKey(item?.label));
      if (!match || !containsOnly(item, ["label", "segments", "evidence_ids"]) || !Array.isArray(item.segments) || item.segments.length !== match.segments.length
        || !Array.isArray(item.evidence_ids) || !item.evidence_ids.includes(source.evidence_id) || !item.evidence_ids.every(id => claimIds.has(id))) return false;
      return item.segments.every(segment => containsOnly(segment, ["label", "value"])
        && match.segments.some(candidate => labelKey(candidate.label) === labelKey(segment.label) && candidate.value === segment.value));
    });
    if (!matches) continue;
    return {
      ...(chartLabel(source.title) ? { title: source.title } : {}),
      items: expected
    };
  }
  return null;
}

function validateChart(type, payload, packet, claimIds) {
  if (type === "STACKED_BAR_CHART") return validateStackedChart(payload, packet, claimIds);
  if (!containsOnly(payload, ["title", "unit", "items"]) || !Array.isArray(payload.items) || payload.items.length < 2 || payload.items.length > 30) return null;
  const suppliedLabels = new Set();
  for (const item of payload.items) {
    const key = labelKey(item?.label);
    if (!containsOnly(item, ["label", "value", "evidence_ids"]) || !chartLabel(item.label) || !chartNumber(item.value)
      || suppliedLabels.has(key) || !Array.isArray(item.evidence_ids) || !item.evidence_ids.length || !item.evidence_ids.every(id => claimIds.has(id))) return null;
    suppliedLabels.add(key);
  }
  for (const { source, fact } of computedSources(packet, claimIds)) {
    if (!fact.series?.length) continue;
    const labels = new Map(fact.series.map(item => [labelKey(item.label), item]));
    if (payload.items.length !== labels.size
      || payload.items.some(item => !item.evidence_ids.includes(source.evidence_id) || labels.get(labelKey(item.label))?.value !== item.value)) continue;
    const items = payload.items.map(item => ({ label: labels.get(labelKey(item.label)).label, value: item.value, evidence_ids: [source.evidence_id] }));
    if (type === "PIE_CHART" && (fact.metric !== "count" || fact.partition !== true || fact.total === 0 || isTwoDimensional(fact))) continue;
    if (type === "LINE_CHART" && !chronological(items)) continue;
    return {
      ...(chartLabel(source.title) ? { title: source.title } : {}),
      ...(chartLabel(fact.unit) ? { unit: fact.unit } : {}),
      items
    };
  }
  return null;
}

const titleCase = value => value.replace(/_/g, " ").replace(/^./, first => first.toUpperCase());

// A two-dimension result as a readable grid: one row per first-dimension value, one column per second-dimension
// value, and a total. Falls back to the long form when it would not fit the table contract.
function crossTab(fact, evidenceId) {
  // "No X set" is the absence of a value, so it follows the real values.
  const unset = label => /^No .+ set$/.test(label);
  const columns = [...new Set(fact.series.map(item => item.parts[1]))].sort((left, right) => Number(unset(left)) - Number(unset(right)));
  const rows = [...new Set(fact.series.map(item => item.parts[0]))];
  if (columns.length > 10 || rows.length > 40) return null;
  const value = new Map(fact.series.map(item => [`${item.parts[0]}\u0000${item.parts[1]}`, item.value]));
  const keys = columns.map((_, index) => `c${index + 1}`);
  return {
    recommended_type: "TABLE",
    structured_payload: {
      columns: [{ key: "row", label: titleCase(fact.group_dimensions[0]) }, ...columns.map((label, index) => ({ key: keys[index], label: label.slice(0, 120) })), { key: "total", label: "Total" }],
      rows: rows.map(row => {
        const values = columns.map(column => value.get(`${row}\u0000${column}`) ?? 0);
        return { cells: { row, ...Object.fromEntries(keys.map((key, index) => [key, String(values[index])])), total: String(values.reduce((sum, item) => sum + item, 0)) }, evidence_ids: [evidenceId] };
      })
    }
  };
}

const requestedForm = question => {
  const table = /\b(?:tables?|tabular|tabulate[ds]?)\b/i.test(question);
  const pie = /\b(?:pie|donut|doughnut)(?: chart)?\b/i.test(question);
  const line = /\bline chart\b/i.test(question);
  const stacked = /\bstack(?:ed)?\b/i.test(question);
  const bar = /\bbar (?:chart|graph)\b/i.test(question);
  const chart = /\b(?:chart|plot|graph)\b/i.test(question) || stacked;
  const numbered = /\bnumbered (?:list|steps?)\b/i.test(question);
  const bullets = numbered || /\b(?:bullet(?:ed|s)?(?: list| points)?|(?:in|as) (?:a )?list|point[- ]?wise)\b/i.test(question);
  const requested = table ? "TABLE" : stacked ? "STACKED_BAR_CHART" : pie ? "PIE_CHART" : line ? "LINE_CHART" : bar ? "BAR_CHART" : bullets ? "BULLET_LIST" : null;
  return { table, pie, line, stacked, bar, chart, bullets, numbered, requested };
};

// The table or chart that shows one native calculation exactly. `form` says what the reader asked for.
function composeFromFact({ source, fact }, packet, claimIds, form) {
  const { table, pie, line, bar, chart, stacked } = form;
  const multi = isTwoDimensional(fact) && fact.metric === "count";
  const metric = fact.metric === "average" ? "Average" : "Count";
  const valueLabel = chartLabel(fact.unit) ? `${metric} (${fact.unit})`.slice(0, 120) : metric;
  const asTable = (groupLabel, valueColumn, entries) => ({
    recommended_type: "TABLE",
    structured_payload: {
      columns: [{ key: "group", label: groupLabel }, { key: "value", label: valueColumn }],
      rows: entries.map(item => ({ cells: { group: item.label, value: item.value === null ? "No samples" : String(item.value) }, evidence_ids: [source.evidence_id] }))
    }
  });
  // A list was asked for: one item per group, each exactly as the native calculation reports it.
  if (fact.series && form.bullets && !table && !chart && fact.series.length && fact.series.every(item => item.value !== null && chartLabel(item.label))) {
    return { recommended_type: "BULLET_LIST", structured_payload: { ...(form.numbered ? { ordered: true } : {}),
      items: fact.series.map(item => ({ text: `${item.label} · ${item.value}${chartLabel(fact.unit) ? ` ${fact.unit}` : ""}`, evidence_ids: [source.evidence_id] })) } };
  }
  if (!fact.series) {
    const label = fact.metric === "average" ? "Average duration" : `Count of ${fact.entity}`;
    const value = fact.value != null && chartLabel(fact.unit) ? `${fact.value} ${fact.unit}` : fact.value;
    return asTable("Metric", "Value", [{ label, value }]);
  }
  if (multi && !table && fact.series.every(item => chartNumber(item.value))) {
    const structured_payload = validateChart("STACKED_BAR_CHART", stackedFromFact(fact, source.evidence_id), packet, claimIds);
    if (structured_payload) return { recommended_type: "STACKED_BAR_CHART", structured_payload };
  } else if (fact.series.length >= 2 && fact.series.every(item => chartNumber(item.value)) && !table) {
    const dated = fact.group_by === "day";
    const recommended_type = pie || chart && !bar && !line && !stacked && !dated && fact.partition === true ? "PIE_CHART"
      : line || dated && !bar ? "LINE_CHART" : "BAR_CHART";
    const payload = { items: fact.series.map(item => ({ label: item.label, value: item.value, evidence_ids: [source.evidence_id] })) };
    const structured_payload = validateChart(recommended_type, payload, packet, claimIds);
    if (structured_payload) return { recommended_type, structured_payload };
    if (chart && !line) {
      const bars = validateChart("BAR_CHART", payload, packet, claimIds);
      if (bars) return { recommended_type: "BAR_CHART", structured_payload: bars };
    }
  }
  const grid = multi ? crossTab(fact, source.evidence_id) : null;
  if (grid) return grid;
  const groupLabel = { day: "Date", severity: "Severity", status: "Status", priority: "Priority" }[fact.group_by]
    || (typeof fact.group_by === "string" ? fact.group_by.charAt(0).toUpperCase() + fact.group_by.slice(1) : "Group");
  return asTable(groupLabel, valueLabel, fact.series);
}

const plainRequested = question => /\b(?:as|in) (?:plain )?(?:text|prose)\b|\bwithout (?:a |any )?(?:chart|table|visual)/i.test(question);

// If a model supplies prose or an unsuitable graphic for a grouped result, the
// same native calculation can still be rendered in the requested format.
function computedPresentation(packet, claims, current) {
  const question = packet.query?.original || packet.query?.text || "";
  if (plainRequested(question)) return null;
  const claimIds = new Set(claims.flatMap(claim => claim.evidence_ids));
  const form = requestedForm(question);
  const entries = computedSources(packet, claimIds).filter(({ fact }) => fact.series?.length || form.table && !fact.series);
  // A stacked chart needs two dimensions: use the cited calculation that has them before one that cannot be stacked.
  const entry = form.stacked
    ? entries.find(({ fact }) => isTwoDimensional(fact) && fact.metric === "count" && fact.partition === true) || entries[0]
    : entries[0];
  if (!entry) return null;
  const { fact } = entry;
  const multi = isTwoDimensional(fact) && fact.metric === "count";
  // A flat chart of "A · B" labels is hard to read: a two-dimension result is shown stacked unless a different form was asked for.
  const upgradeToStacked = multi && !form.table && !form.pie && !form.line && ["BAR_CHART", "PIE_CHART"].includes(current);
  const { requested, chart } = form;
  if (!upgradeToStacked && (requested ? current === requested || requested === "TABLE" && current === "COMPARISON" : chart ? CHART_TYPES.has(current) : current !== "TEXT")) return null;
  return composeFromFact(entry, packet, claimIds, form);
}

const evidenceIdsOf = presentation => {
  const payload = presentation?.structured_payload || {};
  return new Set([...(payload.items || []), ...(payload.rows || [])].flatMap(item => item?.evidence_ids || []));
};

/**
 * A request with several parts can cite several native calculations. The first is the primary visual; each other
 * cited calculation gets its own exact table or chart (at most three), composed only from the calculation itself.
 */
function additionalPresentations(packet, claims, primary) {
  const question = packet.query?.original || packet.query?.text || "";
  if (plainRequested(question)) return [];
  const claimIds = new Set(claims.flatMap(claim => claim.evidence_ids));
  const shown = evidenceIdsOf(primary);
  const entries = computedSources(packet, claimIds).filter(({ fact }) => fact.series?.length);
  // With no primary visual of its own, the first calculation is composed as the primary elsewhere.
  const rest = shown.size ? entries.filter(({ source }) => !shown.has(source.evidence_id)) : entries.slice(1);
  const form = { table: false, pie: false, line: false, stacked: false, bar: false, chart: true, requested: null };
  return rest.slice(0, 3).map(entry => composeFromFact(entry, packet, claimIds, form)).filter(Boolean);
}

module.exports = { CHART_TYPES, isComputedSource, readComputedFact, validateChart, computedPresentation, additionalPresentations, stackedFromFact };
