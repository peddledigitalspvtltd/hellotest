'use strict';
/**
 * The QE report: a read-only projection of one SpecToScript run.
 *
 * Nothing is stored separately. Every figure is read from the results the QE agents and the existing nodes recorded on the
 * run, so a report can always be traced to the node outputs it came from and cannot drift from them. It carries:
 *
 *   invest        the legacy INVEST dashboard, one heatmap row per Story, rendered from the recorded scores
 *   stories       per Story: intake, contract, rules, reuse, scenarios, traceability and its Test Cases
 *   automation    the legacy automation plan: runnable, limited and blocked cases and a structured open action for every
 *                 unresolved ambiguity (what is unknown, who must confirm, which behaviour it blocks)
 *   security      the worst gate status and each case's masked findings
 */
const invest = require('./invest');
const { candidate, readiness } = require('./plan');

const array = value => Array.isArray(value) ? value : [];
const rank = { failed: 3, needs_input: 2, passed: 1 };
const GATE_RANK = { FAILED: 3, PASSED_WITH_WARNINGS: 2, PASSED: 1 };

const snapshotsOf = (run, taskNames) => {
  const names = new Set(taskNames);
  const ids = new Set(array(run.workflow_snapshot?.nodes).filter(node => node.data?.kind === 'artifactTask' && names.has(node.data.artifactTask)).map(node => node.id));
  return array(run.node_results).filter(result => ids.has(result.node_id))
    .flatMap(result => array(result.iterations).length ? result.iterations : [result]).filter(item => item && (item.output || item.execution_context));
};
const packetsOf = snapshot => array((snapshot.execution_context || snapshot.output)?.data);

function storyRecords(run) {
  const stories = new Map();
  const order = ['story-intake', 'contract-comprehension', 'business-rule-discovery', 'existing-test-reuse', 'scenario-design', 'story-assurance', 'test-case-generation'];
  for (const task of order) {
    for (const snapshot of snapshotsOf(run, [task])) {
      for (const packet of packetsOf(snapshot)) {
        if (!packet?.story_id) continue;
        const record = stories.get(packet.story_id) || { story_id: packet.story_id, story_revision: packet.story_revision, story: packet.story || { id: packet.story_id, title: packet.story_id } };
        for (const key of ['story_intake', 'api_contract', 'business_rules', 'existing_test_reuse', 'scenario_design']) if (packet[key]) record[key] = packet[key];
        if (task === 'story-assurance' && packet.story_assurance) record.story_assurance = { verification: packet.story_assurance.verification, summary: packet.story_assurance.assurance_review?.summary };
        if (task === 'test-case-generation') {
          record.cases = array(packet.cases);
          if (packet.test_case_generation?.traceability) record.traceability = packet.test_case_generation.traceability;
          record.generation_status = packet.test_case_generation?.verification?.status || null;
        }
        stories.set(packet.story_id, record);
      }
    }
  }
  return stories;
}

function caseRecords(run, stories) {
  const byKey = new Map();
  const key = (storyId, clientId) => `${storyId}|${clientId}`;
  for (const snapshot of snapshotsOf(run, ['automation-engineer'])) {
    for (const row of array((snapshot.output || {}).data)) {
      const clientId = row.client_id || row.automation?.[0]?.client_id;
      if (!row.story_id || !clientId) continue;
      byKey.set(key(row.story_id, clientId), { ...(byKey.get(key(row.story_id, clientId)) || {}), automation: row.automation?.[0] || null, automation_failures: row.automation_failures || [], automation_input_required: row.automation_input_required || [] });
    }
  }
  for (const snapshot of snapshotsOf(run, ['security-governance'])) {
    for (const row of array((snapshot.output || {}).data)) {
      const scan = row.security_scan;
      if (!scan?.client_id) continue;
      byKey.set(key(row.story_id, scan.client_id), { ...(byKey.get(key(row.story_id, scan.client_id)) || {}), security: scan });
    }
  }
  for (const record of stories.values()) {
    record.case_results = array(record.cases).map((draft, index) => {
      const extra = byKey.get(key(record.story_id, draft.client_id)) || {};
      const automation = extra.automation;
      const state = !automation ? (array(extra.automation_failures).length ? 'blocked' : array(extra.automation_input_required).length ? 'blocked' : 'not_built')
        : automation.completion_status === 'partial' || automation.completion_status === 'blocked' || automation.validation?.status !== 'passed' ? 'limited' : 'runnable';
      const scenarios = array(record.traceability?.rows).filter(row => row.cases.some(item => item.client_id === draft.client_id)).map(row => row.scenario);
      return { case_index: index, client_id: draft.client_id, title: draft.title, scenarios, automation_state: state, security: extra.security ? {
        gate_status: extra.security.gate_status, publication: extra.security.publication, summary: extra.security.summary, findings: array(extra.security.findings) } : null };
    });
  }
}

/** The legacy automation plan: what can run, what is limited, what is blocked, and what a person must answer to unblock it. */
function automationPlan(stories) {
  const plan = { runnable: [], limited: [], blocked: [], not_built: [], open_actions: [] };
  for (const story of stories) {
    const refs = { story_id: story.story_id, display_id: story.story?.display_id || null };
    for (const item of story.case_results || []) plan[{ runnable: 'runnable', limited: 'limited', blocked: 'blocked', not_built: 'not_built' }[item.automation_state]].push({ ...refs, title: item.title, client_id: item.client_id, scenarios: item.scenarios });
    const ambiguous = new Map();
    for (const row of array(story.scenario_design?.obligation_coverage)) if (row.status === 'ambiguous' && row.reference) {
      if (!ambiguous.has(row.reference)) ambiguous.set(row.reference, []);
      ambiguous.get(row.reference).push(row.obligation);
    }
    const known = new Map([...array(story.business_rules?.ambiguities)].map(item => [item.id, item]));
    const pending = new Map(array(story.scenario_design?.pending_confirmation).map(item => [item.ambiguity, item]));
    for (const id of new Set([...ambiguous.keys(), ...pending.keys()])) {
      const detail = known.get(id) || {}, decision = pending.get(id) || {};
      plan.open_actions.push({ ...refs, ambiguity: id, area: decision.area || detail.area || '', unknown: detail.unknown || '', question: decision.required_confirmation || detail.required_confirmation || '',
        automation_impact: decision.automation_impact || 'limit', owner_role: detail.origin === 'contract' ? 'API owner or Dev' : 'Product Owner or Dev', blocked_obligations: ambiguous.get(id) || [],
        blocked_scenarios: array(story.scenario_design?.scenarios).filter(scenario => array(scenario.sources).some(source => (ambiguous.get(id) || []).includes(source))).map(scenario => scenario.id) });
    }
  }
  return plan;
}

function worst(statuses) {
  return statuses.reduce((current, status) => (rank[status] || 0) > (rank[current] || 0) ? status : current, 'passed');
}

function storyStatus(record) {
  return worst([record.story_intake, record.api_contract, record.business_rules, record.existing_test_reuse, record.scenario_design, record.story_assurance]
    .filter(Boolean).map(item => item.verification?.status || 'passed').concat(record.generation_status ? [record.generation_status] : []));
}

function buildQeReport(run) {
  const stories = storyRecords(run);
  caseRecords(run, stories);
  const records = [...stories.values()].map(record => ({ ...record, status: storyStatus(record), display_id: record.story?.display_id || null, title: record.story?.title || record.story_id }));
  const scored = records.filter(record => record.story_intake?.invest?.dimensions).map(record => ({ story_id: record.story_id, display_id: record.story?.display_id || record.story_intake.story_ref?.display_id || null,
    title: record.title, dimensions: record.story_intake.invest.dimensions, overall: record.story_intake.invest.overall, verdict: record.story_intake.invest.verdict, adjustments: record.story_intake.invest.adjustments }));
  const sprint = run.input_payload?.sprint_id || 'not specified';
  const gates = records.flatMap(record => array(record.case_results).map(item => item.security?.gate_status).filter(Boolean));
  const plan = automationPlan(records);
  const scenarios = records.flatMap(record => array(record.scenario_design?.scenarios));
  const obligations = records.flatMap(record => array(record.business_rules?.obligations));
  const trace = records.map(record => record.traceability?.summary).filter(Boolean);
  const report = {
    run: { id: run.id, status: run.status, workflow_name: run.workflow_name || run.workflow_snapshot?.name || null, created_at: run.created_at || null, ended_at: run.ended_at || null,
      sprint_id: sprint, template_version: run.workflow_snapshot?.settings?.template_version ?? null },
    totals: {
      stories: records.length, invest_passed: scored.filter(item => item.verdict === 'PASS').length, invest_scored: scored.length,
      average_invest: scored.length ? Math.round(scored.reduce((total, item) => total + item.overall, 0) / scored.length) : null,
      endpoints: records.reduce((total, record) => total + array(record.api_contract?.endpoints).length, 0), rules: records.reduce((total, record) => total + array(record.business_rules?.rules).length, 0),
      obligations: obligations.length, ambiguities: records.reduce((total, record) => total + array(record.business_rules?.ambiguities).length, 0), scenarios: scenarios.length,
      journeys: scenarios.filter(item => item.type === 'Journey').length, scenarios_covered: trace.reduce((total, item) => total + item.covered, 0), scenarios_not_generated: trace.reduce((total, item) => total + item.not_generated, 0),
      cases: records.reduce((total, record) => total + array(record.cases).length, 0),
      automation: { runnable: plan.runnable.length, limited: plan.limited.length, blocked: plan.blocked.length, not_built: plan.not_built.length },
      security: { gate_status: gates.reduce((current, gate) => (GATE_RANK[gate] || 0) > (GATE_RANK[current] || 0) ? gate : current, gates.length ? 'PASSED' : null),
        failed: gates.filter(gate => gate === 'FAILED').length, warned: gates.filter(gate => gate === 'PASSED_WITH_WARNINGS').length, passed: gates.filter(gate => gate === 'PASSED').length, scanned: gates.length }
    },
    invest: { stories: scored, pass_threshold: invest.PASS_THRESHOLD, html: scored.length ? invest.renderInvestReport({ stories: scored, sprint: String(sprint), label: run.workflow_name || 'Sprint' }) : null },
    stories: records.map(({ story, cases, ...record }) => ({ ...record, case_count: array(cases).length })),
    automation_plan: plan
  };
  return report;
}

/** Cases the workflow would not publish: a failed security gate, as recorded. */
const withheldCases = report => report.stories.flatMap(story => array(story.case_results).filter(item => item.security?.publication === 'withheld').map(item => ({ story_id: story.story_id, title: item.title })));

module.exports = { buildQeReport, automationPlan, withheldCases, candidate, readiness };
