'use strict';
/**
 * Existing test reuse (legacy QE stage 5) and scenario design (legacy QE stage 6).
 *
 * Both are model-assisted and host-verified:
 *
 *   reuse      every cited Library Test Case must exist in the project and every cited obligation must exist in the
 *              business rule review, so reuse is never claimed for an asset that is not there.
 *   scenarios  at least one Journey (three or more steps across two or more operations) unless a specific waiver is given;
 *              every obligation has exactly one disposition (scenario, existing coverage, ambiguity or a specific skip);
 *              behaviour that is only pending has no hard expected result; "missing seed data" is only allowed when no
 *              required state can be reached through the API (self-seedability), otherwise it is "missing setup flow".
 */
const SCENARIO_TYPES = Object.freeze(['Positive', 'Negative', 'Validation', 'Boundary', 'Header', 'Authentication', 'Idempotency', 'Duplicate', 'Collection', 'Delete',
  'Isolation', 'Journey', 'Regression', 'Pending Confirmation']);
const CONFIDENCE = Object.freeze(['Confirmed', 'Partially Confirmed', 'Pending Confirmation']);
const FEASIBILITY = Object.freeze(['Confirmed', 'Needs Payload Variant', 'Missing Seed Data', 'Missing Setup Flow', 'Environment Restricted', 'Pending Evidence', 'Not Applicable']);
const REUSE_DECISIONS = Object.freeze(['REUSE', 'REUSE_WITH_VARIANT', 'NEW_PAYLOAD_REQUIRED', 'LIMITED', 'BLOCKED', 'PENDING_EVIDENCE']);
const COVERAGE_STATUS = Object.freeze(['covered', 'existing', 'skipped', 'ambiguous']);
const IMPACT = Object.freeze(['block', 'limit', 'none']);
const text = (value, limit) => typeof value === 'string' ? value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim().slice(0, limit) : '';
const list = value => Array.isArray(value) ? value : [];

function failure(code, label, errors) {
  const message = `The ${label} did not meet its contract: ${errors.slice(0, 6).join(' ')}`;
  return Object.assign(new Error(message), { code, statusCode: 502, publicMessage: message, validation_errors: errors.slice(0, 20) });
}

/** @param libraryCaseIds Set of Test Case ids that exist in the project; @param obligationIds Set of OBL ids; @param criterionIds Set of AC ids */
function normalizeReuse(value, { libraryCaseIds = new Set(), obligationIds = new Set(), criterionIds = new Set() } = {}) {
  const errors = [];
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw failure('QE_REUSE_INVALID', 'test reuse review', ['The response must be one JSON object.']);
  const covers = new Set([...obligationIds, ...criterionIds]);
  const coverage = list(value.coverage).slice(0, 200).map((item, index) => {
    const caseId = text(item?.test_case_id, 80), subject = text(item?.covers, 80), level = String(item?.coverage || '').toLowerCase();
    if (!libraryCaseIds.has(caseId)) errors.push(`Coverage ${index + 1} cites Test Case ${caseId || '(none)'}, which is not in the project's Library evidence.`);
    if (!covers.has(subject)) errors.push(`Coverage ${index + 1} covers ${subject || '(none)'}, which is not an acceptance criterion or obligation in this review.`);
    if (!['full', 'partial'].includes(level)) errors.push(`Coverage ${index + 1} must be full or partial.`);
    return { covers: subject, test_case_id: caseId, coverage: level, missing_variant: text(item?.missing_variant, 300) || null,
      reason: text(item?.reason, 300) };
  });
  const decisionRow = value.feature_decision && typeof value.feature_decision === 'object' ? value.feature_decision : {};
  const decision = String(decisionRow.decision || '').toUpperCase().replace(/\s+/g, '_');
  if (!['EXTEND', 'NEW'].includes(decision)) errors.push('feature_decision.decision must be EXTEND or NEW.');
  const extended = list(decisionRow.test_case_ids).map(id => text(id, 80)).filter(Boolean);
  extended.filter(id => !libraryCaseIds.has(id)).forEach(id => errors.push(`feature_decision cites Test Case ${id}, which is not in the project's Library evidence.`));
  if (decision === 'EXTEND' && !extended.length) errors.push('EXTEND needs the Test Cases it extends.');
  const reason = text(decisionRow.reason, 400);
  if (!reason) errors.push('feature_decision needs a reason grounded in the evidence.');
  const payloads = list(value.payload_suitability).slice(0, 100).map((item, index) => {
    const caseId = text(item?.test_case_id, 80), choice = String(item?.decision || '').toUpperCase();
    if (!libraryCaseIds.has(caseId)) errors.push(`Payload review ${index + 1} cites Test Case ${caseId || '(none)'}, which is not in the project's Library evidence.`);
    if (!REUSE_DECISIONS.includes(choice)) errors.push(`Payload review ${index + 1} needs a decision of ${REUSE_DECISIONS.join(', ')}.`);
    return { test_case_id: caseId, decision: choice, reason: text(item?.reason, 300) };
  });
  const gaps = list(value.gaps).slice(0, 40).map(item => ({ gap: text(item?.gap, 300), impact: text(item?.impact, 200), action: text(item?.action, 300) })).filter(item => item.gap);
  if (errors.length) throw failure('QE_REUSE_INVALID', 'test reuse review', [...new Set(errors)]);
  return { coverage, feature_decision: { decision, test_case_ids: extended, reason }, payload_suitability: payloads, gaps,
    summary: { reused_cases: new Set(coverage.map(item => item.test_case_id)).size, full: coverage.filter(item => item.coverage === 'full').length, partial: coverage.filter(item => item.coverage === 'partial').length } };
}

/**
 * @param knownRefs   Set of every reference a scenario may cite (acceptance criteria, rules, obligations, ambiguities)
 * @param obligations [{id}] every obligation that needs a disposition
 * @param ambiguityIds Set of ambiguity ids
 * @param libraryCaseIds Set of existing Test Case ids
 */
function normalizeScenarioDesign(value, { knownRefs = new Set(), obligations = [], ambiguityIds = new Set(), libraryCaseIds = new Set() } = {}) {
  const errors = [];
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw failure('QE_SCENARIOS_INVALID', 'scenario design', ['The response must be one JSON object.']);
  if (/```|\bScenario:\s|\bGiven\s.*\bWhen\s/i.test(JSON.stringify(value)) && /\bkarate\b|\*\s+def\s|Feature:/i.test(JSON.stringify(value))) errors.push('Scenario design must not contain automation code.');
  const seen = new Set();
  const obligationIds = new Set(obligations.map(item => item.id));
  const scenarios = list(value.scenarios).slice(0, 120).map((item, index) => {
    const id = text(item?.id, 20);
    if (!/^SCN-\d{3}$/.test(id)) errors.push(`Scenario ${index + 1} must use an id like SCN-001.`);
    if (seen.has(id)) errors.push(`Scenario ${id} is used more than once.`);
    seen.add(id);
    const type = SCENARIO_TYPES.find(name => name.toLowerCase() === String(item?.type || '').toLowerCase());
    if (!type) errors.push(`Scenario ${id || index + 1} needs a type of ${SCENARIO_TYPES.join(', ')}.`);
    const description = text(item?.description, 400);
    if (!description) errors.push(`Scenario ${id || index + 1} needs a description.`);
    const sources = list(item?.sources).map(ref => text(ref, 80)).filter(Boolean);
    if (!sources.length) errors.push(`Scenario ${id || index + 1} must cite an acceptance criterion, rule or obligation.`);
    sources.filter(ref => !knownRefs.has(ref)).forEach(ref => errors.push(`Scenario ${id || index + 1} cites ${ref}, which is not in the supplied evidence.`));
    const confidence = CONFIDENCE.find(name => name.toLowerCase() === String(item?.confidence || '').toLowerCase());
    if (!confidence) errors.push(`Scenario ${id || index + 1} needs a confidence of ${CONFIDENCE.join(', ')}.`);
    const feasibility = FEASIBILITY.find(name => name.toLowerCase() === String(item?.data_feasibility || '').toLowerCase());
    if (!feasibility) errors.push(`Scenario ${id || index + 1} needs a data_feasibility of ${FEASIBILITY.join(', ')}.`);
    const http_status = Number.isInteger(item?.http_status) && item.http_status >= 100 && item.http_status <= 599 ? item.http_status : null;
    const error_code = text(item?.error_code, 120) || null;
    // Behaviour that is not confirmed must not carry a hard expected result.
    if (confidence === 'Pending Confirmation' && (http_status !== null || error_code)) errors.push(`Scenario ${id || index + 1} is pending confirmation, so it must not state an HTTP status or error code.`);
    const states = list(item?.self_seedability).map(state => ({ state: text(state?.state, 200), api_reachable: state?.api_reachable === true, how: text(state?.how, 300) }));
    if (feasibility === 'Missing Seed Data') {
      if (!states.length) errors.push(`Scenario ${id || index + 1} is Missing Seed Data without a self-seedability analysis of its required states.`);
      if (states.some(state => state.api_reachable)) errors.push(`Scenario ${id || index + 1} has a required state that the API can create, so it is Missing Setup Flow, not Missing Seed Data.`);
      if (states.some(state => state.how.length < 8)) errors.push(`Scenario ${id || index + 1} must state why each required state cannot be created through the API.`);
    }
    if (feasibility === 'Missing Setup Flow' && !states.some(state => state.api_reachable && state.how.length >= 8)) errors.push(`Scenario ${id || index + 1} is Missing Setup Flow but names no API call sequence that creates the state.`);
    const steps = list(item?.journey_steps).map(step => ({ operation: text(step?.operation, 120), action: text(step?.action, 300), captures: list(step?.captures).map(capture => text(capture, 80)).filter(Boolean) }));
    if (type === 'Journey') {
      if (steps.length < 3) errors.push(`Journey ${id || index + 1} needs at least three steps.`);
      if (new Set(steps.map(step => step.operation).filter(Boolean)).size < 2) errors.push(`Journey ${id || index + 1} must span at least two operations.`);
    }
    const existing = list(item?.existing_coverage).map(ref => text(ref, 80)).filter(Boolean);
    existing.filter(ref => !libraryCaseIds.has(ref)).forEach(ref => errors.push(`Scenario ${id || index + 1} cites existing coverage ${ref}, which is not in the project's Library evidence.`));
    return { id, description, type, sources, expected: text(item?.expected, 400), http_status, error_code, confidence, data_feasibility: feasibility, self_seedability: states,
      environment: text(item?.environment, 200) || 'environment-independent', setup_summary: text(item?.setup_summary, 400), existing_coverage: existing,
      tag_hint: text(item?.tag_hint, 60) || null, ...(type === 'Journey' ? { journey_steps: steps } : {}) };
  });
  const waiver = text(value.journey_waiver, 400);
  if (!scenarios.some(item => item.type === 'Journey') && waiver.length < 20) errors.push('At least one Journey scenario is required unless every acceptance criterion is a single-operation contract; state that in journey_waiver.');

  const skipped = list(value.skipped_obligations).map(item => ({ obligation: text(item?.obligation, 80), reason: text(item?.reason, 400), evidence: text(item?.evidence, 200) }));
  const coverageGiven = new Map();
  for (const item of list(value.obligation_coverage)) {
    const obligation = text(item?.obligation, 80);
    if (coverageGiven.has(obligation)) errors.push(`Obligation ${obligation} has more than one disposition.`);
    coverageGiven.set(obligation, item);
  }
  const scenarioById = new Map(scenarios.map(item => [item.id, item]));
  const obligation_coverage = obligations.map(({ id }) => {
    const item = coverageGiven.get(id);
    if (!item) { errors.push(`Obligation ${id} has no disposition. Cover it with a scenario, cite existing coverage, record an ambiguity or skip it with a specific reason.`); return { obligation: id, status: 'missing', reference: null }; }
    const status = String(item.status || '').toLowerCase(), reference = text(item.reference, 80);
    if (!COVERAGE_STATUS.includes(status)) errors.push(`Obligation ${id} needs a status of ${COVERAGE_STATUS.join(', ')}.`);
    if (status === 'covered' && !scenarioById.get(reference)?.sources.includes(id)) errors.push(`Obligation ${id} is marked covered by ${reference || '(none)'}, which does not cite it.`);
    if (status === 'existing' && !libraryCaseIds.has(reference)) errors.push(`Obligation ${id} cites existing coverage ${reference || '(none)'}, which is not in the project's Library evidence.`);
    if (status === 'ambiguous' && !ambiguityIds.has(reference)) errors.push(`Obligation ${id} is marked ambiguous by ${reference || '(none)'}, which is not a known ambiguity.`);
    if (status === 'skipped') {
      const skip = skipped.find(row => row.obligation === id);
      if (!skip || skip.reason.length < 15) errors.push(`Obligation ${id} is skipped without a specific reason in skipped_obligations.`);
    }
    return { obligation: id, status, reference: reference || null, note: text(item.note, 300) };
  });
  for (const id of coverageGiven.keys()) if (!obligationIds.has(id)) errors.push(`${id} is not an obligation of this story.`);

  const pending = list(value.pending_confirmation).map(item => {
    const ambiguity = text(item?.ambiguity, 40), impact = String(item?.automation_impact || '').toLowerCase();
    if (!ambiguityIds.has(ambiguity)) errors.push(`pending_confirmation cites ${ambiguity || '(none)'}, which is not a known ambiguity.`);
    if (!IMPACT.includes(impact)) errors.push(`pending_confirmation for ${ambiguity} needs an automation_impact of ${IMPACT.join(', ')}.`);
    return { ambiguity, area: text(item?.area, 160), required_confirmation: text(item?.required_confirmation, 300), automation_impact: impact };
  });
  const gaps = list(value.data_feasibility_gaps).map(item => ({ scenario: text(item?.scenario, 20), gap: text(item?.gap, 300), environment: text(item?.environment, 120), impact: text(item?.impact, 200), action: text(item?.action, 300) })).filter(item => item.gap);
  if (!scenarios.length) errors.push('Report at least one scenario.');
  if (errors.length) throw failure('QE_SCENARIOS_INVALID', 'scenario design', [...new Set(errors)]);
  return { scenarios, obligation_coverage, pending_confirmation: pending, data_feasibility_gaps: gaps, skipped_obligations: skipped, journey_waiver: waiver || null,
    summary: { scenarios: scenarios.length, journeys: scenarios.filter(item => item.type === 'Journey').length, obligations: obligations.length,
      pending: scenarios.filter(item => item.confidence === 'Pending Confirmation').length,
      blocked_by_data: scenarios.filter(item => ['Missing Seed Data', 'Environment Restricted'].includes(item.data_feasibility)).length } };
}

module.exports = { normalizeReuse, normalizeScenarioDesign, SCENARIO_TYPES, CONFIDENCE, FEASIBILITY, REUSE_DECISIONS };
