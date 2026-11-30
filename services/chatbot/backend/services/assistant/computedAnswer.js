"use strict";

const { readComputedFact } = require("@hellotest/knowledge/backend/services/knowledgeGrounding.service");

const singularEntities = new Map([
  ["defects", "defect"], ["stories", "story"], ["test cases", "test case"],
  ["test runs", "test run"], ["test result attempts", "test result attempt"]
]);
const valueLabel = (value, unit) => `${value}${unit === "milliseconds" ? " ms" : ""}`;

function computedAnswer(hits, projectId) {
  const entry = (hits || []).map(hit => ({ hit, snapshot: readComputedFact(hit, projectId) }))
    .find(({ hit, snapshot }) => hit?.citation?.id && snapshot && singularEntities.has(snapshot.entity));
  if (!entry) return null;
  const { hit, snapshot } = entry;
  const average = snapshot.metric === "average";
  const filters = Object.values(snapshot.filters || {}).filter(value => typeof value === "string").join(" ");
  const noun = !average && snapshot.value === 1 ? singularEntities.get(snapshot.entity) : snapshot.entity;
  const subject = [filters, noun].filter(Boolean).join(" ");
  const scope = snapshot.scope === "All matching records in the selected application." ? "the selected application" : "the selected project";
  const cite = `[${hit.citation.id}]`;
  const facts = [];
  let summary;
  if (Array.isArray(snapshot.series) && snapshot.complete === true) {
    if (snapshot.series.length) {
      const description = snapshot.comparison ? `Comparison for ${snapshot.entity}` : `${average ? "Average duration" : "Count"} for ${subject} by ${snapshot.group_by}`;
      summary = `${description} in ${scope}${snapshot.period?.complete_calendar_days ? ` over ${snapshot.period.complete_calendar_days} complete UTC days` : ""}.`;
      for (const { label, value, sample_count } of snapshot.series) {
        if (typeof label !== "string" || (value !== null && !Number.isFinite(value))) return null;
        facts.push(value === null ? `${label} · No measured duration.`
          : `${label} · ${valueLabel(value, snapshot.unit)}${Number.isFinite(sample_count) ? ` across ${sample_count} measured records` : ""}.`);
      }
      if (snapshot.comparison && Number.isFinite(snapshot.difference?.value)) {
        const higher = snapshot.difference.higher_label;
        facts.push(higher ? `${higher} is higher by ${valueLabel(snapshot.difference.value, snapshot.unit)}.` : "Both groups have the same value.");
      }
    } else summary = average ? `No measured durations are available for ${subject} in ${scope}.` : `There are 0 ${subject} in ${scope}.`;
  } else if (average && snapshot.value === null) summary = `No measured durations are available for ${subject} in ${scope}.`;
  else if (Number.isFinite(snapshot.value)) {
    summary = average ? `The average duration for ${subject} in ${scope} is ${valueLabel(snapshot.value, snapshot.unit)} across ${snapshot.sample_count} measured ${snapshot.sample_count === 1 ? "record" : "records"}.`
      : `There ${snapshot.value === 1 ? "is" : "are"} ${snapshot.value} ${subject} in ${scope}.`;
  } else return null;

  const supported = [summary, ...facts];
  return {
    content: [`${summary} ${cite}`, ...facts.map(statement => `- ${statement} ${cite}`)].join("\n"),
    status: "answered", citations: [hit.citation],
    answer_structure: { summary, findings: facts, recommendations: [], evidence_gaps: [],
      supported_claims: supported.map(statement => ({ statement, citation_ids: [hit.citation.id] })) },
    safety: { deterministic_guardrail: true, deterministic_live_answer: true, computed_fact: true }
  };
}

module.exports = { computedAnswer };
