"use strict";

const CHART_TYPES = new Set(["BAR_CHART", "LINE_CHART", "PIE_CHART"]);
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
    if (fact.complete !== true || !Array.isArray(fact.series) || fact.series.length > 30
      || fact.series.some(item => !chartLabel(item?.label) || !(chartNumber(item.value) || item.value === null))
      || new Set(fact.series.map(item => labelKey(item.label))).size !== fact.series.length) return null;
    if (fact.metric === "count" && (!Number.isSafeInteger(fact.total)
      || fact.series.some(item => !Number.isSafeInteger(item.value) || item.value < 0)
      || fact.series.reduce((total, item) => total + item.value, 0) !== fact.total)) return null;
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

function validateChart(type, payload, packet, claimIds) {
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
    if (type === "PIE_CHART" && (fact.metric !== "count" || fact.partition !== true || fact.total === 0)) continue;
    if (type === "LINE_CHART" && !chronological(items)) continue;
    return {
      ...(chartLabel(source.title) ? { title: source.title } : {}),
      ...(chartLabel(fact.unit) ? { unit: fact.unit } : {}),
      items
    };
  }
  return null;
}

// If a model supplies prose or an unsuitable graphic for a grouped result, the
// same native calculation can still be rendered in the requested format.
function computedPresentation(packet, claims, current) {
  const question = packet.query?.original || packet.query?.text || "";
  if (/\b(?:as|in) (?:plain )?(?:text|prose)\b|\bwithout (?:a |any )?(?:chart|table|visual)/i.test(question)) return null;
  const claimIds = new Set(claims.flatMap(claim => claim.evidence_ids));
  const table = /\btable\b/i.test(question);
  const pie = /\bpie(?: chart)?\b/i.test(question);
  const line = /\bline chart\b/i.test(question);
  const bar = /\bbar (?:chart|graph)\b/i.test(question);
  const chart = /\b(?:chart|plot|graph)\b/i.test(question);
  const requested = table ? "TABLE" : pie ? "PIE_CHART" : line ? "LINE_CHART" : bar ? "BAR_CHART" : null;
  if (requested ? current === requested || requested === "TABLE" && current === "COMPARISON" : chart ? CHART_TYPES.has(current) : current !== "TEXT") return null;
  const entry = computedSources(packet, claimIds).find(({ fact }) => fact.series?.length || table && !fact.series);
  if (!entry) return null;
  const { fact, source } = entry;
  const metric = fact.metric === "average" ? "Average" : "Count";
  const valueLabel = chartLabel(fact.unit) ? `${metric} (${fact.unit})`.slice(0, 120) : metric;
  const asTable = (groupLabel, valueLabel, entries) => ({
    recommended_type: "TABLE",
    structured_payload: {
      columns: [{ key: "group", label: groupLabel }, { key: "value", label: valueLabel }],
      rows: entries.map(item => ({ cells: { group: item.label, value: item.value === null ? "No samples" : String(item.value) }, evidence_ids: [source.evidence_id] }))
    }
  });
  if (!fact.series) {
    const label = fact.metric === "average" ? "Average duration" : `Count of ${fact.entity}`;
    const value = fact.value != null && chartLabel(fact.unit) ? `${fact.value} ${fact.unit}` : fact.value;
    return asTable("Metric", "Value", [{ label, value }]);
  }
  if (fact.series.length >= 2 && fact.series.every(item => chartNumber(item.value)) && !table) {
    const dated = fact.group_by === "day";
    const recommended_type = pie || chart && !bar && !line && !dated && fact.partition === true ? "PIE_CHART"
      : line || dated && !bar ? "LINE_CHART" : "BAR_CHART";
    const payload = { items: fact.series.map(item => ({ label: item.label, value: item.value, evidence_ids: [source.evidence_id] })) };
    const structured_payload = validateChart(recommended_type, payload, packet, claimIds);
    if (structured_payload) return { recommended_type, structured_payload };
    if (chart && !line) {
      const bars = validateChart("BAR_CHART", payload, packet, claimIds);
      if (bars) return { recommended_type: "BAR_CHART", structured_payload: bars };
    }
  }
  const groupLabel = { day: "Date", severity: "Severity", status: "Status", priority: "Priority" }[fact.group_by]
    || (typeof fact.group_by === "string" ? fact.group_by.charAt(0).toUpperCase() + fact.group_by.slice(1) : "Group");
  return asTable(groupLabel, valueLabel, fact.series);
}

module.exports = { CHART_TYPES, isComputedSource, readComputedFact, validateChart, computedPresentation };
