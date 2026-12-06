'use strict';
/**
 * Test case design from the scenario plan (legacy QE stage 7).
 *
 * Scenario design decides what must be covered; Test Case generation turns that into reviewable cases. This module gives the
 * generator the plan as evidence and then checks, on the host, which scenarios the generated cases actually cover. The
 * legacy rule was "one test case per scenario" and "automation candidate and automation readiness are separate decisions";
 * both are derived here from the plan instead of being left to the model:
 *
 *   candidate   a scenario is a candidate when it has a confirmed expected result and a feasible data path
 *   readiness   Ready, Limited, Blocked or Pending Evidence from its data feasibility and confidence
 */
const SCENARIO_ID = /\bSCN-\d{3}\b/g;
const PLAN_LIMIT_BYTES = 22 * 1024;

const candidate = scenario => scenario.confidence !== 'Pending Confirmation' && scenario.data_feasibility !== 'Not Applicable';
function readiness(scenario) {
  if (scenario.confidence === 'Pending Confirmation' || scenario.data_feasibility === 'Pending Evidence') return 'Pending Evidence';
  if (['Missing Seed Data', 'Environment Restricted'].includes(scenario.data_feasibility)) return 'Blocked';
  if (['Needs Payload Variant', 'Missing Setup Flow'].includes(scenario.data_feasibility) || scenario.confidence === 'Partially Confirmed') return 'Limited';
  if (scenario.data_feasibility === 'Not Applicable') return 'Not Applicable';
  return 'Ready';
}

const trim = (value, limit) => String(value || '').slice(0, limit);

/** The plan as bounded evidence for the generator, with the traceability instruction it must follow. */
function scenarioPlanEvidence(design) {
  if (!design?.scenarios?.length) return undefined;
  let limit = 240;
  const build = () => design.scenarios.map(item => ({ id: item.id, type: item.type, description: trim(item.description, limit), sources: item.sources, expected: trim(item.expected, limit),
    http_status: item.http_status, confidence: item.confidence, data_feasibility: item.data_feasibility, setup_summary: trim(item.setup_summary, 160),
    automation_candidate: candidate(item) ? 'Yes' : 'No', automation_readiness: readiness(item),
    ...(item.type === 'Journey' ? { journey_steps: item.journey_steps.map(step => ({ operation: step.operation, action: trim(step.action, 120), captures: step.captures })) } : {}) }));
  let scenarios = build();
  while (Buffer.byteLength(JSON.stringify(scenarios)) > PLAN_LIMIT_BYTES && limit > 60) { limit = Math.floor(limit * 0.7); scenarios = build(); }
  // Past the text floor, keep Journeys first and then plan order, and say how many scenarios the generator is not shown.
  const omitted = [];
  if (Buffer.byteLength(JSON.stringify(scenarios)) > PLAN_LIMIT_BYTES) {
    const ranked = scenarios.map((item, index) => ({ item, index })).sort((a, b) => (b.item.type === 'Journey') - (a.item.type === 'Journey') || a.index - b.index);
    const kept = [];
    for (const entry of ranked) {
      if (Buffer.byteLength(JSON.stringify([...kept, entry.item])) <= PLAN_LIMIT_BYTES) kept.push(entry.item); else omitted.push(entry.item.id);
    }
    scenarios = scenarios.filter(item => kept.includes(item));
  }
  return {
    scenarios,
    ...(omitted.length ? { omitted_scenarios: omitted } : {}),
    pending_confirmation: design.pending_confirmation?.map(item => ({ ambiguity: item.ambiguity, area: item.area })) || [],
    instruction: 'Create one Test Case per scenario, giving priority to Journey scenarios and then to higher-risk behaviour when the case limit is smaller than the plan. '
      + 'Begin each Test Case description with the exact line "Scenario: SCN-001" (use the scenario ids it covers, comma separated). Keep a negative case to one changed condition. '
      + 'Do not state an HTTP status or error code for a scenario that is Pending Confirmation. Cases for scenarios whose automation_readiness is Blocked or Pending Evidence stay manual drafts and name the missing input in their preconditions.'
  };
}

/** Merges the plan into the generator's supporting evidence without disturbing what is already there. */
function withScenarioPlan(supporting, packet) {
  const plan = scenarioPlanEvidence(packet?.scenario_design);
  if (!plan) return supporting;
  return { ...(supporting || {}), scenario_plan: plan,
    context_provenance: `${supporting?.context_provenance ? `${supporting.context_provenance} ` : ''}The scenario plan is the reviewed coverage target; each scenario cites the criteria, rules and obligations it covers.` };
}

/** Which scenarios the generated cases cover, which they do not, and which cases name a scenario that does not exist. */
function scenarioTraceability(cases, design) {
  const known = new Map((design?.scenarios || []).map(item => [item.id, item]));
  const mapped = new Map();
  const unknown = [];
  (Array.isArray(cases) ? cases : []).forEach((draft, index) => {
    const ids = [...new Set(String(draft?.description || '').replace(/<[^>]*>/g, ' ').match(SCENARIO_ID) || [])];
    for (const id of ids) {
      if (!known.has(id)) { unknown.push({ case_index: index, scenario: id }); continue; }
      if (!mapped.has(id)) mapped.set(id, []);
      mapped.get(id).push({ case_index: index, title: draft.title, client_id: draft.client_id });
    }
  });
  const rows = [...known.values()].map(item => ({ scenario: item.id, type: item.type, description: item.description, automation_candidate: candidate(item) ? 'Yes' : 'No', automation_readiness: readiness(item),
    cases: mapped.get(item.id) || [], status: mapped.has(item.id) ? 'covered' : 'not_generated' }));
  const uncovered = rows.filter(row => row.status === 'not_generated');
  return { rows, unknown_references: unknown, summary: { scenarios: rows.length, covered: rows.length - uncovered.length, not_generated: uncovered.length,
    journeys_covered: rows.filter(row => row.type === 'Journey' && row.status === 'covered').length, journeys: rows.filter(row => row.type === 'Journey').length } };
}

module.exports = { scenarioPlanEvidence, withScenarioPlan, scenarioTraceability, candidate, readiness };
