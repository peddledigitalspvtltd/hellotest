'use strict';
/**
 * The QE agents of the SpecToScript workflow, as native `artifactTask` nodes.
 *
 *   story-intake            legacy stage 1   model, INVEST scored and clamped by the host
 *   contract-comprehension  legacy stage 3   no model, reviewed sources and repository routes
 *   business-rule-discovery legacy stage 4   model, host-checked rule, obligation and ambiguity grammar
 *   existing-test-reuse     legacy stage 5   model, every cited Library case must exist
 *   scenario-design         legacy stage 6   model, Journey, obligation disposition and self-seedability gates
 *   security-governance     legacy stage 9   no model, deterministic PII and secret gate per Test Case
 *
 * The story-level agents run inside "For each Story" and extend the revision-pinned Story packet, exactly like Story
 * Assurance. Security governance runs inside "For each Test Case". Each result is revision-pinned and carries a
 * verification block, so downstream nodes and the QE report can tell what passed, what needs attention and why.
 */
const invest = require('./invest');
const { comprehendContract } = require('./contract');
const { normalizeBusinessRules, CATEGORIES, CATEGORY_LABELS } = require('./businessRules');
const { normalizeReuse, normalizeScenarioDesign, SCENARIO_TYPES, CONFIDENCE, FEASIBILITY, REUSE_DECISIONS } = require('./scenarios');
const security = require('./security');
const library = require('./library');
const model = require('./model');

const STORY_TASKS = new Set(['story-intake', 'contract-comprehension', 'business-rule-discovery', 'existing-test-reuse', 'scenario-design']);
const CASE_TASKS = new Set(['security-governance']);
const TASKS = new Set([...STORY_TASKS, ...CASE_TASKS]);
const MODEL_TASKS = new Set(['story-intake', 'business-rule-discovery', 'existing-test-reuse', 'scenario-design']);
const PERMISSIONS = Object.freeze({
  'story-intake': ['requirement.view', 'requirement.ai'], 'contract-comprehension': ['requirement.view'],
  'business-rule-discovery': ['requirement.view', 'requirement.ai'], 'existing-test-reuse': ['requirement.view', 'requirement.ai', 'testcase.view'],
  'scenario-design': ['requirement.view', 'requirement.ai'], 'security-governance': ['testcase.view']
});
const list = value => Array.isArray(value) ? value : [];

// ── contracts written for the model ────────────────────────────────────────────────────────────────────────────────────
const INTAKE_CONTRACT = `Return one JSON object:
{"acceptance_criteria":[{"text":"business-language action + expected outcome","testable":true,"note":"optional"}],
 "api_hints":{"endpoint":"METHOD /path or null","source_system":"or null","target_market":"or null","auth":"or null"},
 "ambiguities":[{"severity":"INFO|WARNING|BLOCKING","message":"..."}],
 "invest":{"I":{"score":0-100,"rationale":"one sentence"},"N":{...},"V":{...},"E":{...},"S":{...},"T":{...}}}
Rules: extract only what the Story states. Do not add acceptance criteria that are not in it and do not turn business criteria into technical assertions. Mark a criterion testable:false when it has no observable outcome. Do not infer headers, payloads or error codes; capture an endpoint, source system, market or authentication hint only if the Story names it.
Score each INVEST dimension 0-100 with these bands (use values between bands when it fits better):
I Independent: 100 self-contained · 70 soft dependency · 30 hard dependency · 0 blocks or is blocked.
N Negotiable: 100 outcomes only · 80 minor implementation hints · 50 mixed · 20 dictates implementation, layout or stack.
V Valuable: 100 explicit user or business benefit · 70 implied · 30 unclear or enabler only · 0 none.
E Estimable: 100 concrete and bounded · 75 one or two minor unknowns · 40 several unknowns, needs a spike · 10 vague throughout.
S Small: 100 one to three criteria · 80 four or five · 50 six or more, may need splitting · 10 epic-sized.
T Testable: 100 every criterion observable · 75 one vague criterion · 40 several lack measurable outcomes · 0 subjective or missing.
The host computes the weighted overall and the pass threshold, and lowers any score that its counts do not support.`;

const RULES_CONTRACT = `Return one JSON object:
{"rules":[{"id":"BR-JIRA|ARCH|ENTITY|CODE-001","source":"JIRA|ARCH|ENTITY|CODE","statement":"...","testable":true|false|"out_of_scope","evidence":["AC1","EP-001"],"notes":""}],
 "obligations":[{"id":"OBL-FIELD|ENUM|REL|IDEMP|DUP|COLL|DEL|ISO|ERR-001","category":"FIELD|ENUM|REL|IDEMP|DUP|COLL|DEL|ISO|ERR","condition":"...","expected":"...","http_status":400|null,"error_code":"..."|null,"confirmed":true,"evidence":["BR-JIRA-001"]}],
 "ambiguities":[{"id":"AMB-001","area":"...","unknown":"...","required_confirmation":"..."}],
 "risk_areas":[{"risk":"...","severity":"INFO|WARNING|HIGH","impact":"..."}],
 "category_status":[{"category":"FIELD","status":"not_applicable","reason":"specific reason"}]}
Rules: derive a rule only from the Story criteria, the extracted API contract or an existing Library case. An obligation is a behaviour that scenario design must cover, skip or mark ambiguous; it must be confirmed and cite evidence (an acceptance criterion id, a contract endpoint id such as EP-001, a Library case id, or a rule id of this review). Behaviour that is only likely, or that rests on a contract ambiguity (ids starting AMB-C), is an ambiguity, never an obligation. Do not assign scenario ids. Do not hard-code values the evidence does not contain.
Every one of the nine categories (${CATEGORIES.map(category => `${category} ${CATEGORY_LABELS[category]}`).join('; ')}) must have at least one obligation or appear in category_status as not_applicable with a specific reason. Silently omitting a category is a failure.`;

const REUSE_CONTRACT = `Return one JSON object:
{"coverage":[{"covers":"OBL-... or AC1","test_case_id":"id from library_cases","coverage":"full|partial","missing_variant":"or null","reason":"..."}],
 "feature_decision":{"decision":"EXTEND|NEW","test_case_ids":["ids from library_cases"],"reason":"..."},
 "payload_suitability":[{"test_case_id":"id from library_cases","decision":"${REUSE_DECISIONS.join('|')}","reason":"..."}],
 "gaps":[{"gap":"...","impact":"block|limit|none","action":"..."}]}
Rules: a Library case counts as coverage only when it checks the same behaviour, preconditions and outcome; a matching title is not evidence. Cite only ids from library_cases. Prefer EXTEND when a related case covers the same concern and extending it will not mix unrelated setup. Do not force an unrelated case. When nothing applicable exists, return empty coverage, decision NEW and describe the gap.`;

const SCENARIO_CONTRACT = `Return one JSON object:
{"scenarios":[{"id":"SCN-001","description":"...","type":"${SCENARIO_TYPES.join('|')}","sources":["AC1","BR-JIRA-001","OBL-FIELD-001"],"expected":"observable result","http_status":null,"error_code":null,
   "confidence":"${CONFIDENCE.join('|')}","data_feasibility":"${FEASIBILITY.join('|')}","self_seedability":[{"state":"required resource state","api_reachable":true,"how":"endpoint sequence, or why it cannot be created"}],
   "environment":"environment-independent","setup_summary":"resources and quantities","existing_coverage":["library case ids"],"tag_hint":"@journey",
   "journey_steps":[{"operation":"POST /v1/x","action":"...","captures":["id"]}]}],
 "obligation_coverage":[{"obligation":"OBL-...","status":"covered|existing|skipped|ambiguous","reference":"SCN-001 | library case id | AMB id","note":""}],
 "pending_confirmation":[{"ambiguity":"AMB-001","area":"...","required_confirmation":"...","automation_impact":"block|limit|none"}],
 "data_feasibility_gaps":[{"scenario":"SCN-001","gap":"...","environment":"...","impact":"...","action":"..."}],
 "skipped_obligations":[{"obligation":"OBL-...","reason":"specific test-scope reason","evidence":"..."}],
 "journey_waiver":"only when every criterion is a single-operation contract; otherwise empty"}
Rules: every scenario cites an acceptance criterion, rule or obligation that exists. Every obligation has exactly one disposition. Write at least one Journey (three or more steps across two or more operations, capturing ids between steps) unless a waiver applies. Behaviour that is not confirmed is Pending Confirmation with no HTTP status or error code. Missing data affects feasibility, not whether a valid scenario exists: before Missing Seed Data, list each required state and whether API calls can create it; if any can, the scenario is Missing Setup Flow and names the call sequence. Do not write automation code.`;

// ── evidence ───────────────────────────────────────────────────────────────────────────────────────────────────────────
const storyEvidence = (story, helpers) => {
  const snapshot = helpers.storyAiSnapshot(story);
  return { id: story.id, display_id: story.display_id || null, title: snapshot.title, description: snapshot.description, acceptance_criteria: snapshot.acceptance_criteria,
    specification_content: snapshot.specification_content, gherkin_scenarios: snapshot.gherkin_scenarios, priority: snapshot.priority, sprint: story.sprint || null };
};
const criterionRefs = intake => list(intake?.acceptance_criteria).map(item => item.id);
const trimContract = contract => contract && ({ endpoints: list(contract.endpoints).map(({ evidence, ...endpoint }) => ({ ...endpoint, evidence_classes: [...new Set(list(evidence).map(item => item.evidence_class))] })),
  story_endpoint: contract.story_endpoint, ambiguities: contract.ambiguities, coverage_gaps: contract.coverage_gaps });

function verification(status, checks, limitations = []) { return { status, checks, limitations }; }

async function modelFor({ run, node, user, helpers }) {
  return require('../../agents/agentRegistry.service').resolveModel(run.project_id, user.id, node.data.llmIntegrationId || run.input_payload?.integration_id || undefined, 'ai.agentic.workflow');
}

// ── one story ──────────────────────────────────────────────────────────────────────────────────────────────────────────
async function runStory({ task, run, node, user, signal, story, output, helpers, integration }) {
  const guidance = helpers.taskGuidance(node);
  const modelRun = async (contract, evidence, validate) => {
    const calls = [];
    const outcome = await model.generateContract({ integration, task, guidance, contract, evidence, validate, signal, onModelCall: call => calls.push(call) });
    return { ...outcome, model_execution: { model_calls: outcome.model_calls, repaired: outcome.repaired, effective_model: outcome.effective_model } };
  };
  const revisionPin = { story_id: story.id, story_revision: output.story_revision };

  if (task === 'story-intake') {
    const supporting = await helpers.supportingStoryContext(run, node, user, story, signal);
    const evidence = { story: storyEvidence(story, helpers), ...(supporting?.story_attachments ? { attached_files: supporting.story_attachments, attachment_guidance: supporting.context_provenance } : {}) };
    const hasCriteria = list(evidence.story.acceptance_criteria).length > 0 || list(evidence.story.gherkin_scenarios).length > 0 || String(evidence.story.description || '').trim().length >= 30;
    const { result, model_execution } = await modelRun(INTAKE_CONTRACT, evidence, value => invest.normalizeAssessment(value, { storyHasCriteria: hasCriteria }));
    const story_ref = { story_id: story.id, display_id: story.display_id || null, title: evidence.story.title };
    const report = { invest_html: invest.renderInvestReport({ stories: [{ ...story_ref, dimensions: result.invest.dimensions, overall: result.invest.overall, verdict: result.invest.verdict, adjustments: result.invest.adjustments }],
      sprint: story.sprint || run.input_payload?.sprint_id || 'not specified', priority: evidence.story.priority != null ? String(evidence.story.priority) : 'not specified' }) };
    output.story_intake = { ...revisionPin, ...result, story_ref, report, model_execution,
      verification: verification(result.status === 'passed' ? 'passed' : 'needs_input', ['story_identity', 'story_revision', 'invest_rubric_ceilings', 'weighted_overall'],
        result.status === 'blocked' ? ['The story has no acceptance criteria; downstream stages have little to work from.'] : result.status === 'needs_attention' ? [`The overall INVEST score is below ${invest.PASS_THRESHOLD}.`] : []) };
    return;
  }

  if (task === 'contract-comprehension') {
    const apiEvidence = require('../storyApiContractEvidence');
    const storyContracts = await apiEvidence.loadStoryApiContracts({ run, user, story, signal }).catch(() => undefined);
    const sources = await require('../workflowSourceEvidence').loadSourceEvidence({ run, node, user, story }).catch(() => undefined);
    const contract = comprehendContract({ storyContracts, repositoryApi: sources?.api, hint: output.story_intake?.api_hints?.endpoint });
    output.api_contract = { ...revisionPin, ...contract,
      verification: verification(contract.summary.has_evidence ? (contract.ambiguities.length ? 'needs_input' : 'passed') : 'needs_input', ['story_revision', 'evidence_ranking', 'ambiguity_for_unconfirmed_values'],
        [...contract.coverage_gaps, ...(contract.ambiguities.length ? [`${contract.ambiguities.length} contract ambiguit${contract.ambiguities.length === 1 ? 'y' : 'ies'} need confirmation.`] : [])]) };
    return;
  }

  if (task === 'business-rule-discovery' || task === 'existing-test-reuse' || task === 'scenario-design') {
    const intake = output.story_intake;
    if (!intake || intake.story_revision !== output.story_revision) throw helpers.fail('Connect Story Intake before this agent so its criteria and revision are available.', 409);
    // A stage that failed or was blocked upstream is never fed to the next one: it is recorded as skipped, with no model call.
    const upstream = task === 'business-rule-discovery' ? [['Story Intake', intake]]
      : [['Story Intake', intake], ['Business Rule Discovery', output.business_rules]];
    const stalled = upstream.find(([, record]) => record?.failure || record?.status === 'blocked');
    if (stalled) {
      const message = stalled[1].failure ? `${stalled[0]} did not complete, so this stage was skipped. Fix that stage and run again.` : `${stalled[0]} is blocked because the Story has no acceptance criteria, so this stage was skipped.`;
      const key = { 'business-rule-discovery': 'business_rules', 'existing-test-reuse': 'existing_test_reuse', 'scenario-design': 'scenario_design' }[task];
      output[key] = { ...revisionPin, failure: { code: 'QE_UPSTREAM_INCOMPLETE', message, validation_errors: [] }, verification: verification('needs_input', ['story_revision'], [message]) };
      return;
    }
    const contract = output.api_contract;
    const criteria = list(intake.acceptance_criteria);
    const contractAmbiguities = list(contract?.ambiguities);
    const cases = await helpers.withDatabaseConnectionRetry(() => library.loadLibraryCases({ projectId: run.project_id, appTypeId: run.app_type_id, story }), signal).catch(() => []);
    const libraryIds = new Set(cases.map(item => item.id));

    if (task === 'business-rule-discovery') {
      const allowedRefs = new Set([...criterionRefs(intake), ...list(contract?.endpoints).map(item => item.id), ...cases.map(item => item.id)]);
      const blockedRefs = new Set(contractAmbiguities.map(item => item.id));
      const evidence = { story: storyEvidence(story, helpers), acceptance_criteria: criteria, api_hints: intake.api_hints, story_ambiguities: intake.ambiguities, api_contract: trimContract(contract), library_cases: cases };
      const { result, model_execution } = await modelRun(RULES_CONTRACT, evidence, value => normalizeBusinessRules(value, { allowedRefs, blockedRefs }));
      // Contract ambiguities are never dropped: they travel with the rules so scenario design can disposition them.
      const ambiguities = [...contractAmbiguities.map(item => ({ id: item.id, area: item.area, unknown: item.detail, required_confirmation: item.required_confirmation, origin: 'contract' })),
        ...result.ambiguities.map(item => ({ ...item, origin: 'rules' }))];
      output.business_rules = { ...revisionPin, ...result, ambiguities, model_execution,
        verification: verification(ambiguities.length ? 'needs_input' : 'passed', ['story_revision', 'identifier_grammar', 'obligations_confirmed_with_evidence', 'no_obligation_from_ambiguity', 'obligation_category_completeness'],
          ambiguities.length ? [`${ambiguities.length} ambiguit${ambiguities.length === 1 ? 'y' : 'ies'} stay open; their behaviour has no hard expected result.`] : []) };
      return;
    }

    const rules = output.business_rules;
    if (!rules || rules.story_revision !== output.story_revision) throw helpers.fail('Connect Business Rule Discovery before this agent so its obligations are available.', 409);
    const obligations = list(rules.obligations);
    const ambiguityIds = new Set(list(rules.ambiguities).map(item => item.id));

    if (task === 'existing-test-reuse') {
      const evidence = { acceptance_criteria: criteria, obligations: obligations.map(({ id, category, condition, expected }) => ({ id, category, condition, expected })), library_cases: cases,
        api_endpoints: list(contract?.endpoints).map(({ id, method, path }) => ({ id, method, path })) };
      const { result, model_execution } = await modelRun(REUSE_CONTRACT, evidence, value => normalizeReuse(value, { libraryCaseIds: libraryIds, obligationIds: new Set(obligations.map(item => item.id)), criterionIds: new Set(criterionRefs(intake)) }));
      output.existing_test_reuse = { ...revisionPin, ...result, library_cases_considered: cases.length, model_execution,
        verification: verification(result.gaps.length ? 'needs_input' : 'passed', ['story_revision', 'cited_cases_exist', 'cited_subjects_exist'], result.gaps.map(item => item.gap).slice(0, 5)) };
      return;
    }

    const reuse = output.existing_test_reuse;
    const knownRefs = new Set([...criterionRefs(intake), ...list(rules.rules).map(item => item.id), ...obligations.map(item => item.id), ...ambiguityIds, ...list(contract?.endpoints).map(item => item.id)]);
    const evidence = { story: storyEvidence(story, helpers), acceptance_criteria: criteria, rules: list(rules.rules).map(({ id, statement, testable }) => ({ id, statement, testable })),
      obligations: obligations.map(({ id, category, condition, expected, http_status, error_code }) => ({ id, category, condition, expected, http_status, error_code })),
      ambiguities: rules.ambiguities, api_contract: trimContract(contract), existing_coverage: reuse ? { coverage: reuse.coverage, feature_decision: reuse.feature_decision, payload_suitability: reuse.payload_suitability } : null,
      library_cases: cases.map(({ id, display_id, title }) => ({ id, display_id, title })) };
    const { result, model_execution } = await modelRun(SCENARIO_CONTRACT, evidence, value => normalizeScenarioDesign(value, { knownRefs, obligations, ambiguityIds, libraryCaseIds: libraryIds }));
    output.scenario_design = { ...revisionPin, ...result, model_execution,
      verification: verification(result.summary.pending || result.pending_confirmation.length ? 'needs_input' : 'passed',
        ['story_revision', 'journey_scenario', 'every_obligation_dispositioned', 'no_hard_result_for_pending_behaviour', 'self_seedability_before_missing_seed_data'],
        result.pending_confirmation.length ? [`${result.pending_confirmation.length} behaviour${result.pending_confirmation.length === 1 ? '' : 's'} pending confirmation.`] : []) };
  }
}

async function executeStoryTask({ task, run, node, user, signal, onProgress, context, helpers }) {
  const packets = context.input;
  if (!Array.isArray(packets) || packets.length > helpers.MAX_STORIES) throw helpers.fail('Connect For each Story output; QE agents accept up to 100 Story packets.');
  await helpers.access(user, run.project_id, PERMISSIONS[task]);
  const integration = MODEL_TASKS.has(task) ? await modelFor({ run, node, user, helpers }) : null;
  const results = [], seen = new Set();
  for (let index = 0; index < packets.length; index++) {
    helpers.assertActive(signal);
    const packet = packets[index];
    if (!packet || typeof packet !== 'object' || Array.isArray(packet)) throw helpers.fail('Each QE agent input must be a recorded Story packet.', 422);
    const story = await helpers.loadStory(run, user, packet, signal);
    if (seen.has(story.id)) throw helpers.fail('The QE agent input contains a duplicate Story. Use the complete For each Story output once.', 409);
    seen.add(story.id);
    if (task !== 'story-intake' && packet.story_revision !== helpers.revision(story)) throw helpers.fail('Connect the revision-pinned output of the preceding QE agent.', 409);
    const output = { ...packet, story_id: story.id, story_revision: helpers.revision(story), story: helpers.storyAiSnapshot(story) };
    // Rerunning an earlier stage invalidates everything derived from it.
    const downstream = { 'story-intake': ['api_contract', 'business_rules', 'existing_test_reuse', 'scenario_design'], 'contract-comprehension': ['business_rules', 'existing_test_reuse', 'scenario_design'],
      'business-rule-discovery': ['existing_test_reuse', 'scenario_design'], 'existing-test-reuse': ['scenario_design'], 'scenario-design': [] }[task];
    for (const key of downstream) delete output[key];
    await onProgress({ percent: Math.round(index * 100 / Math.max(1, packets.length)), current_item: index + 1, total_items: packets.length, completed_items: results.map(item => helpers.taskResult(task, item)) });
    try {
      await helpers.modelTrace.run({ project_id: run.project_id, app_type_id: run.app_type_id, actor_id: user.id, mcp_context_depth: 1, mcp_context: 'supplied_native_evidence',
        evidence_scope: { sprint_id: run.input_payload.sprint_id, story_id: story.id }, native_evidence: { story_id: story.id, story_revision: output.story_revision, artifact_task: task } },
      () => runStory({ task, run, node, user, signal, story, output, helpers, integration }));
    } catch (failure) {
      helpers.assertActive(signal);
      // A model or contract failure for one Story is recorded on that Story; the Sprint continues.
      const key = { 'story-intake': 'story_intake', 'business-rule-discovery': 'business_rules', 'existing-test-reuse': 'existing_test_reuse', 'scenario-design': 'scenario_design', 'contract-comprehension': 'api_contract' }[task];
      if (!['QE_INTAKE_INVALID', 'QE_RULES_INVALID', 'QE_REUSE_INVALID', 'QE_SCENARIOS_INVALID', 'AI_OUTPUT_TRUNCATED', 'AI_BUDGET_EXCEEDED'].includes(failure.code)) throw failure;
      const message = String(failure.publicMessage || failure.message).slice(0, 600);
      output[key] = { story_id: story.id, story_revision: output.story_revision, failure: { code: failure.code, message, validation_errors: failure.validation_errors || [] },
        verification: verification('needs_input', ['story_revision'], [message]) };
    }
    results.push(output);
  }
  const incomplete = results.filter(packet => helpers.resultOf(task, packet)?.verification?.status === 'needs_input').length;
  const metadata = { processed: results.length, artifact_task: task, generation_mode: MODEL_TASKS.has(task) ? 'native' : 'deterministic', publication_status: 'proposal', requires_human_review: true,
    ...(incomplete ? { outcome: 'partial', incomplete_item_count: incomplete, message: `${incomplete} Story result${incomplete === 1 ? '' : 's'} need review.` } : {}),
    verification: { status: incomplete ? 'needs_input' : results.length ? 'passed' : 'not_required', checks: results.length ? ['project_and_sprint_scope', 'story_revision', 'host_contract'] : [], limitations: [] } };
  return { __workflow_result: { output: { ...metadata, data: results.map(packet => helpers.taskResult(task, packet)) }, context: { ...metadata, data: results } } };
}

// ── one Test Case ──────────────────────────────────────────────────────────────────────────────────────────────────────
async function executeCaseTask({ task, run, node, user, signal, onProgress, context, helpers }) {
  const items = context.input;
  if (!Array.isArray(items) || items.length !== 1 || !items[0] || typeof items[0] !== 'object') throw helpers.fail('Security Governance needs one revision-pinned Story packet from the For each Test Case loop.', 422);
  await helpers.access(user, run.project_id, PERMISSIONS[task]);
  const packet = items[0], draft = context.item, caseIndex = run.iteration_index;
  if (packet.cases?.[caseIndex]?.client_id !== draft.client_id) throw helpers.fail('The selected Test Case does not match its revision-pinned Story packet. Reconnect the For each Test Case input.', 409);
  const story = await helpers.loadStory(run, user, packet, signal);
  if (packet.story_revision !== helpers.revision(story)) throw helpers.fail('A Story changed during this workflow. Start a new run to use its current acceptance criteria.', 409);
  const automation = packet.automation?.[caseIndex] || packet.automation_by_case?.[draft.client_id] || null;
  const testData = packet.test_data_by_case?.[draft.client_id] || null;
  const scan = security.scanCase({ draft, testData, automation });
  const record = { story_id: story.id, story_revision: packet.story_revision, client_id: draft.client_id, case_index: caseIndex, title: draft.title, case_fingerprint: helpers.fingerprint(draft),
    ...scan, scanned_at: new Date().toISOString(),
    verification: verification(scan.gate_status === security.GATES.PASSED ? 'passed' : 'needs_input', ['deterministic_scan', 'masked_findings', 'case_fingerprint'],
      scan.gate_status === security.GATES.FAILED ? [`Security gate FAILED: ${scan.summary.blockers} blocking finding${scan.summary.blockers === 1 ? '' : 's'}. The case is withheld from the Library until they are fixed.`]
        : scan.gate_status === security.GATES.PASSED_WITH_WARNINGS ? [`${scan.summary.warnings} finding${scan.summary.warnings === 1 ? '' : 's'} need a person to confirm they are synthetic.`] : []) };
  const nextPacket = { ...packet, security_by_case: { ...(packet.security_by_case || {}), [draft.client_id]: record } };
  const row = { story_id: packet.story_id, story_revision: packet.story_revision, story: packet.story, case_index: caseIndex, client_id: draft.client_id, title: draft.title, security_scan: record };
  const metadata = { processed: 1, artifact_task: task, generation_mode: 'deterministic', publication_status: 'proposal', requires_human_review: scan.gate_status !== security.GATES.PASSED,
    ...(scan.gate_status === security.GATES.FAILED ? { outcome: 'security_gate_failed' } : scan.gate_status === security.GATES.PASSED_WITH_WARNINGS ? { outcome: 'security_review_required' } : {}),
    verification: record.verification };
  await onProgress({ percent: 100, current_item: 1, total_items: 1, completed_items: [row] });
  return { __workflow_result: { output: { ...metadata, data: [row] }, context: { ...metadata, data: [nextPacket] } } };
}

/** The per-Story row each story-level QE task contributes to the node's recorded output. */
function taskResult(task, packet) {
  const row = { story_id: packet.story_id, story_revision: packet.story_revision, story: { id: packet.story_id, title: packet.story?.title || packet.story_id } };
  const key = { 'story-intake': 'story_intake', 'contract-comprehension': 'api_contract', 'business-rule-discovery': 'business_rules', 'existing-test-reuse': 'existing_test_reuse', 'scenario-design': 'scenario_design' }[task];
  if (key) row[key] = packet[key];
  return row;
}
const resultOf = (task, packet) => packet[{ 'story-intake': 'story_intake', 'contract-comprehension': 'api_contract', 'business-rule-discovery': 'business_rules', 'existing-test-reuse': 'existing_test_reuse', 'scenario-design': 'scenario_design' }[task]];

module.exports = { TASKS, STORY_TASKS, CASE_TASKS, MODEL_TASKS, PERMISSIONS, executeStoryTask, executeCaseTask, taskResult, resultOf };
